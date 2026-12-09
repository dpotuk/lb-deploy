/**
 * Движок LazyBuyer — работает на ПК пользователя (внутри агента).
 * Говорит с антидетектами через их Local API и CDP. Слушает только 127.0.0.1 на случайном порту,
 * запросы принимает только от своего агента (секрет в заголовке). Наружу его выставляет агент через hub.
 */
const http = require('http');
const crypto = require('crypto');
const express = require('express');
const { WebSocketServer } = require('ws');

const { createProviders } = require('./providers');
const BrowserSession = require('./browser-session');
const creds = require('./credentials');
const { normalizeProfileInput, parseCookies, toCdpCookies } = require('./formats');
function startEngine({ secret = crypto.randomBytes(24).toString('hex'), log = console.log } = {}) {
const providers = createProviders();
// токены, введённые с телефона, важнее значений из .env
const savedCreds = creds.load();
for (const [id, c] of Object.entries(savedCreds)) {
  const p = providers.get(id);
  if (p && c && typeof c.token === 'string') p.setToken(c.token);
  if (p && c) p.loggedOut = !!c.loggedOut;
}
const browsers = new Map(); // 'browser:profileId' -> BrowserSession

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '5mb' }));
const safeEq = (a, b) => typeof a === 'string' && a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
function requireAuth(req, res, next) {
  if (!safeEq(req.headers['x-engine-secret'], secret)) return res.status(401).json({ error: 'unauthorized' });
  next();
}
const wrap = (fn) => (req, res) =>
  fn(req, res).catch((e) => {
    console.error('[api]', e.message);
    res.status(e.status || 500).json({ error: e.message });
  });

function provider(req) {
  const p = providers.get(req.params.browser);
  if (!p) throw Object.assign(new Error('Неизвестный браузер'), { status: 404 });
  return p;
}

async function browsersStatus() {
  return Promise.all(
    [...providers.values()].map(async (p) => ({
      id: p.id,
      label: p.label,
      color: p.color,
      online: await p.status(),
      canLaunch: !!p.exePath,
      hint: p.setupHint(),
      auth: p.auth,
      caps: p.caps,
      hasToken: !!p.token,
      // «вошёл»: токен есть (или не нужен) и пользователь не нажимал «Выйти»
      signedIn: !p.loggedOut && (p.auth.mode !== 'required' || !!p.token),
    }))
  );
}

app.get('/api/status', requireAuth, wrap(async (req, res) => {
  res.json({ browsers: await browsersStatus() });
}));

app.get('/api/profiles', requireAuth, wrap(async (req, res) => {
  const force = req.query.force === '1';
  const status = await browsersStatus();
  const errors = {};
  const profiles = [];
  await Promise.all(
    status.filter((s) => s.online && s.signedIn && (!req.query.browser || s.id === req.query.browser)).map(async (s) => {
      const p = providers.get(s.id);
      try {
        const [list, open] = await Promise.all([p.profiles({ force }), p.openSet()]);
        for (const pr of list) profiles.push({ ...pr, browser: p.id, open: open.has(pr.id) || !!pr.running });
        // открытые профили, которых нет в списке (например, без токена облака)
        for (const id of open) {
          if (!list.some((x) => x.id === id)) {
            profiles.push({ id, serial: '', name: id, group: '', remark: '', ip: '', country: '', tags: [], browser: p.id, open: true });
          }
        }
      } catch (e) {
        errors[p.id] = e.message;
      }
    })
  );
  res.json({ browsers: status, profiles, errors });
}));

app.post('/api/b/:browser/login', requireAuth, wrap(async (req, res) => {
  const p = provider(req);
  const token = String((req.body && req.body.token) || '').trim();
  if (token.length > 4096) return res.status(400).json({ error: 'Слишком длинный токен' });
  if (!(await p.status())) return res.status(409).json({ error: `${p.label} не запущен на ПК — сначала запусти его` });
  const old = p.token;
  const oldOut = p.loggedOut;
  if (token || p.auth.mode !== 'optional' || !old) p.setToken(token);
  p.loggedOut = false;
  try {
    await p.verify();
  } catch (e) {
    p.setToken(old);
    p.loggedOut = oldOut;
    const msg = /не JSON/.test(e.message) ? `${p.label}: токен не подошёл (${e.message.slice(0, 160)})` : e.message;
    return res.status(400).json({ error: msg });
  }
  const all = creds.load();
  all[p.id] = { token: p.token, loggedOut: false, savedAt: new Date().toISOString() };
  creds.save(all);
  res.json({ ok: true });
}));

app.post('/api/b/:browser/logout', requireAuth, wrap(async (req, res) => {
  const p = provider(req);
  p.setToken('');
  p.loggedOut = true;
  const all = creds.load();
  all[p.id] = { token: '', loggedOut: true };
  creds.save(all);
  res.json({ ok: true });
}));

// ---------- профили: создание / редактирование / удаление / куки ----------
app.get('/api/b/:browser/groups', requireAuth, wrap(async (req, res) => {
  res.json({ groups: await provider(req).groups() });
}));

/** Положить куки в профиль через сам браузер (работает в любом антидетекте). Профиль при этом запускается. */
async function injectCookies(p, profileId, cookies) {
  const b = await getBrowser(p.id, profileId);
  await b.cdp.send('Storage.setCookies', { cookies: toCdpCookies(cookies) });
  return cookies.length;
}

app.post('/api/b/:browser/profiles', requireAuth, wrap(async (req, res) => {
  const p = provider(req);
  if (!p.caps.create) return res.status(400).json({ error: `${p.label}: создание профилей не поддерживается` });
  let input;
  try {
    input = normalizeProfileInput(req.body);
  } catch (e) {
    return res.status(400).json({ error: e.message });
  }
  const id = await p.createProfile(input);
  let opened = false;
  let warning = '';
  if (input.cookies.length && !p.caps.nativeCookies) {
    try {
      await injectCookies(p, id, input.cookies);
      opened = true;
    } catch (e) {
      warning = 'Профиль создан, но куки не загрузились: ' + e.message + '. Открой профиль и импортируй куки ещё раз.';
    }
  }
  res.json({ ok: true, id, opened, warning });
}));

app.patch('/api/b/:browser/profiles/:id', requireAuth, wrap(async (req, res) => {
  const p = provider(req);
  let input;
  try {
    input = normalizeProfileInput(req.body, { requireName: false });
  } catch (e) {
    return res.status(400).json({ error: e.message });
  }
  const nonNativeCookies = input.cookies.length && !p.caps.nativeCookies;
  const cookies = input.cookies;
  if (nonNativeCookies) input.cookies = [];
  await p.updateProfile(req.params.id, input);
  let warning = '';
  if (nonNativeCookies) {
    try {
      await injectCookies(p, req.params.id, cookies);
    } catch (e) {
      warning = 'Изменения сохранены, но куки не загрузились: ' + e.message;
    }
  }
  res.json({ ok: true, warning });
}));

app.delete('/api/b/:browser/profiles/:id', requireAuth, wrap(async (req, res) => {
  const p = provider(req);
  const key = `${p.id}:${req.params.id}`;
  const b = browsers.get(key);
  if (b) {
    b.close();
    browsers.delete(key);
    await p.stop(req.params.id).catch(() => {});
  }
  await p.deleteProfile(req.params.id);
  res.json({ ok: true });
}));

app.post('/api/b/:browser/profiles/:id/cookies', requireAuth, wrap(async (req, res) => {
  const p = provider(req);
  let cookies;
  try {
    cookies = parseCookies(req.body && req.body.cookies);
  } catch (e) {
    return res.status(400).json({ error: e.message });
  }
  if (!cookies.length) return res.status(400).json({ error: 'Куки пустые' });
  const n = await injectCookies(p, req.params.id, cookies);
  res.json({ ok: true, count: n });
}));

app.post('/api/b/:browser/launch', requireAuth, wrap(async (req, res) => {
  provider(req).launchApp();
  res.json({ ok: true });
}));

app.post('/api/b/:browser/profiles/:id/stop', requireAuth, wrap(async (req, res) => {
  const p = provider(req);
  const key = `${p.id}:${req.params.id}`;
  const b = browsers.get(key);
  if (b) {
    b.close();
    browsers.delete(key);
  }
  await p.stop(req.params.id);
  res.json({ ok: true });
}));

async function getBrowser(browserId, profileId, { headless = false } = {}) {
  const p = providers.get(browserId);
  if (!p) throw new Error('Неизвестный браузер: ' + browserId);
  const key = `${browserId}:${profileId}`;
  let b = browsers.get(key);
  if (b && b.alive) return b;
  const ws = await p.start(profileId, { headless });
  b = new BrowserSession(key, ws, (dead) => {
    if (browsers.get(key) === dead) browsers.delete(key);
  });
  // «скрытый» — только если профиль запустили мы и без окна; уже открытый на ПК остаётся обычным окном
  b.headless = !!headless && !p.lastStartReused;
  b.wasRunning = !!p.lastStartReused;
  await b.connect();
  browsers.set(key, b);
  return b;
}

// --- WebSocket «живого экрана» ---
const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 1024 * 1024 });

wss.on('connection', async (ws, req) => {
  const url = new URL(req.url, 'http://x');
  if (!safeEq(req.headers['x-engine-secret'], secret)) return ws.close(4001, 'unauthorized');
  const profileId = url.searchParams.get('profile');
  const browserId = url.searchParams.get('browser') || 'adspower';
  if (!profileId) return ws.close(4002, 'no profile');

  const send = (obj) => {
    if (ws.readyState === 1) ws.send(JSON.stringify(obj));
  };
  const viewer = {
    send,
    sendFrame(meta, b64) {
      // если сеть не успевает — пропускаем кадр
      if (ws.readyState !== 1 || ws.bufferedAmount > 2 * 1024 * 1024) {
        b && b.frameAck();
        return;
      }
      ws.send(JSON.stringify({ t: 'frame', ...meta, d: b64 }));
    },
  };

  let b;
  try {
    send({ t: 'status', text: 'Запускаю профиль…' });
    const hidden = url.searchParams.get('hidden') === '1';
    const aspect = Number(url.searchParams.get('aspect')) || 1.9;
    b = await getBrowser(browserId, profileId, { headless: hidden });
    b.setViewer(viewer, { maxWidth: Number(url.searchParams.get('w')) || 1280, quality: Number(url.searchParams.get('q')) || 60 });
    await b.attach();
    send({ t: 'status', text: '' });
    send({ t: 'mode', headless: b.headless });
    if (b.headless && !b.autoFitted) {
      // окна на ПК нет — сразу делаем «экран» под пропорции телефона
      b.autoFitted = true;
      b.fitWindow(aspect).catch((e) => log('[fit] ' + e.message));
    } else if (hidden && b.wasRunning && !b.headless && !b.hintSent) {
      b.hintSent = true;
      send({ t: 'toast', text: 'Профиль уже был открыт на ПК обычным окном. Чтобы открыть его скрыто — закрой профиль и открой снова.' });
    }
  } catch (e) {
    send({ t: 'error', text: e.message });
    return ws.close();
  }

  ws.on('message', async (raw) => {
    let m;
    try {
      m = JSON.parse(raw.toString());
    } catch (_) {
      return;
    }
    try {
      switch (m.t) {
        case 'ack': return b.frameAck();
        case 'tap': return await b.tap(m.x, m.y, { button: m.button || 'left', clickCount: m.count || 1 });
        case 'hover': return await b.hover(m.x, m.y);
        case 'wheel': return await b.wheel(m.x, m.y, m.dx, m.dy);
        case 'text': return await b.text(m.text);
        case 'key': return await b.key(m.key);
        case 'nav': return await b.navigate(m.url);
        case 'back': return await b.history(-1);
        case 'fwd': return await b.history(1);
        case 'reload': return await b.reload();
        case 'tab': b.userActed = true; return await b.attach(m.targetId);
        case 'newtab': b.userActed = true; return await b.newTab(m.url);
        case 'closetab': return await b.closeTab(m.targetId);
        case 'quality': return await b.setQuality(m.q);
        case 'dialog': return await b.dialog(m.accept, m.text);
        case 'fitwindow': return await b.fitWindow(m.aspect);
        case 'restorewindow': {
          const r = await b.restoreWindow();
          return send({ t: 'toast', text: r ? 'Размер окна на ПК восстановлен' : 'Окно и так в исходном размере' });
        }
      }
    } catch (e) {
      log(`[${m.t}] ${e.message}`);
      send({ t: 'toast', text: e.message });
    }
  });
  ws.on('close', () => b && b.dropViewer(viewer));
});

// --- запуск ---
return new Promise((resolve) => {
  server.listen(0, '127.0.0.1', async () => {
    const port = server.address().port;
    for (const p of providers.values()) {
      const on = await p.status();
      log(`   ${on ? '🟢' : '⚪'} ${p.label.padEnd(13)} ${p.baseUrl}${on ? '' : '  (не запущен)'}`);
    }
    resolve({ port, secret, providers, close: () => server.close() });
  });
});
}

module.exports = { startEngine };
