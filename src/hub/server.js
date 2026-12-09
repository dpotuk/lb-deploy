/**
 * LazyBuyer Hub — центральный сервер: бот, мини-апп, регистрация по инвайтам, тарифы, админка.
 * Сами антидетекты он не трогает — всё выполняют агенты на ПК пользователей.
 */
const path = require('path');
const os = require('os');
const fs = require('fs');
const http = require('http');
const express = require('express');
const { WebSocketServer } = require('ws');
require('dotenv').config({ path: path.join(__dirname, '..', '..', '.env') });

const db = require('./db');
const { Relay } = require('./relay');
const { validateInitData, Sessions } = require('../auth');
const Bot = require('../bot');
const { startQuickTunnel } = require('../tunnel');
const { parseFile } = require('../account-import');

// ---------------- конфиг ----------------
const env = (k, d = '') => (process.env[k] || d).trim();
const cfg = {
  botToken: env('BOT_TOKEN'),
  adminIds: env('ADMIN_IDS', env('ALLOWED_USER_IDS')).split(',').map((s) => Number(s.trim())).filter(Boolean),
  port: Number(env('PORT', '8787')),
  host: env('HOST', '127.0.0.1'),
  publicUrl: env('PUBLIC_URL').replace(/\/+$/, ''),
  cloudflared: env('CLOUDFLARED_PATH', 'cloudflared'),
  localAgent: env('LOCAL_AGENT', '1') !== '0',
  noBot: env('NO_BOT') === '1',
  noTunnel: env('NO_TUNNEL') === '1',
};
if (!cfg.botToken) {
  // Режим первичной настройки: токена ещё нет — поднимаем простую веб-форму,
  // пользователь вставляет токен в браузере, мы сохраняем его в .env и перезапускаемся.
  const ENV_PATH = path.join(__dirname, '..', '..', '.env');
  const page = (msg = '', err = '') => `<!doctype html><html lang="ru"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>LazyBuyer — настройка</title>
<style>:root{color-scheme:dark}body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#0e0f1a;color:#eceefb;font:16px/1.5 -apple-system,Segoe UI,Roboto,sans-serif}
.card{width:min(440px,92vw);background:#171a2b;border:1px solid #262a40;border-radius:18px;padding:28px}
h1{font-size:1.3rem;margin:0 0 6px}p{color:#9aa0c0;margin:0 0 18px;font-size:.95rem}
label{display:block;font-weight:600;margin:0 0 8px}
input{width:100%;box-sizing:border-box;padding:14px;border-radius:12px;border:1px solid #2d3250;background:#0e0f1a;color:#eceefb;font-size:16px;font-family:ui-monospace,monospace}
button{width:100%;margin-top:14px;padding:15px;border:0;border-radius:13px;background:#5b6cff;color:#fff;font-size:1rem;font-weight:600;cursor:pointer}
.err{background:#3a1420;border:1px solid #e5484d;color:#ffb4b9;padding:10px 12px;border-radius:10px;margin-bottom:14px;font-size:.9rem}
.ok{color:#43d17a}.hint{font-size:.82rem;color:#7a80a0;margin-top:12px}</style></head>
<body><form class="card" method="post" action="/setup">
<h1>LazyBuyer запускается 🛋</h1><p>Остался один шаг — вставь токен бота из BotFather.</p>
${err ? `<div class="err">${err}</div>` : ''}${msg ? `<p class="ok">${msg}</p>` : ''}
<label>Токен бота</label>
<input name="token" placeholder="123456789:AA..." autocomplete="off" autofocus required>
<button type="submit">Сохранить и запустить</button>
<div class="hint">Токен сохраняется только на этом сервере, в файле .env. После сохранения сервис перезапустится за несколько секунд.</div>
</form></body></html>`;

  const setupApp = express();
  setupApp.use(express.urlencoded({ extended: false }));
  setupApp.get(['/', '/setup'], (req, res) => res.type('html').send(page()));
  setupApp.post('/setup', async (req, res) => {
    const token = String((req.body && req.body.token) || '').trim();
    if (!/^\d{6,}:[A-Za-z0-9_-]{30,}$/.test(token)) {
      return res.type('html').send(page('', 'Это не похоже на токен бота. Скопируй его целиком из BotFather.'));
    }
    // проверяем токен у Telegram, чтобы не уйти в цикл перезапусков с нерабочим токеном
    try {
      const r = await fetch(`https://api.telegram.org/bot${token}/getMe`).then((x) => x.json());
      if (!r || !r.ok) return res.type('html').send(page('', 'Telegram не принял этот токен. Проверь, что скопирован верный и целиком.'));
    } catch (e) {
      return res.type('html').send(page('', 'Не удалось проверить токен (нет связи с Telegram). Попробуй ещё раз.'));
    }
    try {
      let txt = '';
      try { txt = fs.readFileSync(ENV_PATH, 'utf8'); } catch (_) {}
      txt = /^BOT_TOKEN=.*$/m.test(txt) ? txt.replace(/^BOT_TOKEN=.*$/m, `BOT_TOKEN=${token}`) : (txt + `\nBOT_TOKEN=${token}\n`);
      fs.writeFileSync(ENV_PATH, txt);
    } catch (e) {
      return res.type('html').send(page('', 'Не удалось сохранить токен на сервере: ' + e.message));
    }
    res.type('html').send(page('Готово! Бот запускается, через 5–10 секунд обнови страницу — откроется приложение.'));
    setTimeout(() => process.exit(0), 600); // systemd перезапустит уже с токеном
  });
  const setupSrv = http.createServer(setupApp);
  setupSrv.listen(cfg.port, cfg.host, () => console.log(`⚙️  Режим настройки: открой сайт и вставь токен бота (http://${cfg.host}:${cfg.port})`));
  return; // остальной хаб не запускаем, пока нет токена
}
if (!cfg.adminIds.length) console.warn('⚠️  ADMIN_IDS пуст — админки не будет. Напиши боту /start, он покажет твой ID.');

const D = db.load();
if (D.settings.adminContact === '' && env('ADMIN_CONTACT')) D.settings.adminContact = env('ADMIN_CONTACT');
const relay = new Relay();
const sessions = new Sessions(7 * 24 * 3600 * 1000);
const adminLinks = new Map(); // одноразовые ссылки входа в веб-админку
let publicUrl = cfg.publicUrl;
let bot = null;

// ---------------- пользователи и доступ ----------------
const now = () => Date.now();
const isAdmin = (uid) => cfg.adminIds.includes(Number(uid));
const planById = (id) => D.plans.find((p) => p.id === id);

function access(u) {
  if (!u) return { active: false, reason: 'no_user' };
  if (isAdmin(u.id)) return { active: true, reason: 'admin' };
  if (u.banned) return { active: false, reason: 'banned' };
  if (!u.plan || !planById(u.plan)) return { active: false, reason: 'no_plan' };
  if (u.planUntil && u.planUntil < now()) return { active: false, reason: 'expired' };
  return { active: true, reason: 'ok' };
}
const maxProfiles = (u) => (isAdmin(u.id) ? 0 : (planById(u.plan) || {}).maxProfiles || 0);

function ensureAdminUser(tgUser) {
  let u = D.users[tgUser.id];
  if (!u) {
    u = D.users[tgUser.id] = { id: tgUser.id, createdAt: now(), plan: 'pro', planUntil: null, settings: {} };
    db.audit('system', 'admin_registered', { id: tgUser.id });
  }
  return u;
}

function touch(u, tgUser) {
  const was = u.lastSeen || 0;
  u.lastSeen = now();
  if (tgUser) {
    u.name = [tgUser.first_name, tgUser.last_name].filter(Boolean).join(' ') || u.name || '';
    u.username = tgUser.username || u.username || '';
  }
  if (now() - was > 15000) db.save();
}

const plural = (n, one, few, many) => (n % 10 === 1 && n % 100 !== 11 ? one : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20) ? few : many);
const freeUsed = () => Object.values(D.users).filter((u) => u.free).length;

function redeemInvite(codeRaw, tgUser) {
  const code = String(codeRaw || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const inv = Object.values(D.invites).find((i) => i.code.replace(/-/g, '') === code);
  if (!code) throw new Error('Введи инвайт-код');
  if (!inv || inv.disabled) throw new Error('Такого кода нет или он отключён');
  if (inv.maxUses && inv.uses >= inv.maxUses) throw new Error('Этот код уже использован');
  if (!D.settings.registrationOpen) throw new Error('Регистрация сейчас закрыта');
  if (inv.free && freeUsed() >= D.settings.freeSlots) throw new Error('Бесплатные места закончились');
  if (!planById(inv.plan)) throw new Error('Тариф этого кода больше не существует');
  inv.uses = (inv.uses || 0) + 1;
  const u = (D.users[tgUser.id] = {
    id: tgUser.id,
    createdAt: now(),
    plan: inv.plan,
    planUntil: inv.days ? now() + inv.days * 86400000 : null,
    free: !!inv.free,
    invite: inv.code,
    settings: {},
  });
  touch(u, tgUser);
  db.audit(tgUser.id, 'registered', { invite: inv.code, plan: inv.plan });
  db.save();
  return u;
}

function publicMe(u) {
  const a = relay.get(u.id);
  const plan = planById(u.plan);
  return {
    id: u.id,
    name: u.name,
    username: u.username,
    isAdmin: isAdmin(u.id),
    access: access(u),
    plan: plan ? { id: plan.id, name: plan.name, maxProfiles: maxProfiles(u), periodDays: plan.periodDays || 0 } : null,
    planUntil: u.planUntil || null,
    settings: u.settings || {},
    agent: {
      paired: !!(u.agent && u.agent.tokenHash),
      online: !!a,
      host: (a && a.meta.host) || (u.agent && u.agent.host) || '',
      lastSeen: (u.agent && u.agent.lastSeen) || null,
      version: (a && a.meta.version) || '',
    },
    profilesUsed: totalProfiles(u.id),
    adminContact: D.settings.adminContact,
  };
}

// кэш количества профилей пользователя по браузерам (для лимитов тарифа)
const profileCache = new Map(); // userId -> { [browser]: [keys...] }
const totalProfiles = (uid) => Object.values(profileCache.get(uid) || {}).reduce((n, k) => n + k.length, 0);
function allowedKeys(u) {
  const max = maxProfiles(u);
  const byB = profileCache.get(u.id) || {};
  const all = Object.keys(byB).sort().flatMap((b) => byB[b].map((k) => `${b}:${k}`));
  return new Set(max ? all.slice(0, max) : all);
}

// ---------------- HTTP ----------------
const app = express();
app.disable('x-powered-by');
app.set('trust proxy', true);
app.use(express.json({ limit: '5mb' }));
app.use(express.static(path.join(__dirname, '..', '..', 'public'), { setHeaders: (res) => res.setHeader('Cache-Control', 'no-store') }));
app.use('/downloads', express.static(path.join(__dirname, '..', '..', 'downloads')));

const wrap = (fn) => (req, res, next) =>
  Promise.resolve(fn(req, res, next)).catch((e) => {
    if (!e.status || e.status >= 500) console.error('[hub]', e.message);
    res.status(e.status || 500).json({ error: e.message, code: e.code });
  });
const httpErr = (status, msg, code) => Object.assign(new Error(msg), { status, code });

// --- вход ---
app.post('/api/auth', wrap(async (req, res) => {
  const v = validateInitData(req.body && req.body.initData, cfg.botToken);
  if (!v.ok) throw httpErr(401, 'Открой LazyBuyer через Telegram-бота');
  let u = D.users[v.user.id];
  if (!u && isAdmin(v.user.id)) u = ensureAdminUser(v.user);
  if (!u) {
    const invite = req.body.invite;
    if (!invite) {
      return res.json({ needInvite: true, freeLeft: Math.max(0, D.settings.freeSlots - freeUsed()), adminContact: D.settings.adminContact, registrationOpen: D.settings.registrationOpen });
    }
    try {
      u = redeemInvite(invite, v.user);
    } catch (e) {
      throw httpErr(400, e.message, 'invite');
    }
    if (bot) bot.notifyAdmins(`🆕 Новый пользователь: ${u.name || u.id}${u.username ? ' @' + u.username : ''} (инвайт ${u.invite})`);
  }
  touch(u, v.user);
  res.json({ token: sessions.create(u.id), me: publicMe(u) });
}));

function auth(req, res, next) {
  const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  const s = sessions.check(token);
  const u = s && D.users[s.userId];
  if (!u) return res.status(401).json({ error: 'unauthorized' });
  req.user = u;
  touch(u);
  next();
}
const adminOnly = (req, res, next) => (isAdmin(req.user.id) ? next() : res.status(403).json({ error: 'Только для админа' }));
function activeOnly(req, res, next) {
  const a = access(req.user);
  if (!a.active) return res.status(402).json({ error: a.reason === 'banned' ? 'Доступ заблокирован' : 'Подписка не активна', code: a.reason });
  next();
}

app.get('/api/me', auth, (req, res) => res.json(publicMe(req.user)));
app.post('/api/ping', auth, (req, res) => res.json({ ok: true, agentOnline: !!relay.get(req.user.id) }));
app.post('/api/me/settings', auth, (req, res) => {
  const s = req.body || {};
  const st = (req.user.settings = req.user.settings || {});
  if (['auto', 'light', 'dark'].includes(s.theme)) st.theme = s.theme;
  if (['indigo', 'violet', 'blue', 'teal', 'green', 'rose', 'amber'].includes(s.accent)) st.accent = s.accent;
  if (['onest', 'inter', 'manrope', 'system'].includes(s.font)) st.font = s.font;
  if (['small', 'normal', 'large'].includes(s.fontSize)) st.fontSize = s.fontSize;
  if (typeof s.hiddenProfiles === 'boolean') st.hiddenProfiles = s.hiddenProfiles;
  db.save();
  res.json({ ok: true, settings: st });
});
app.get('/api/plans', auth, (req, res) =>
  res.json({ plans: D.plans.filter((p) => p.public), adminContact: D.settings.adminContact, payments: { stars: false, crypto: false } })
);

// --- сопряжение ПК ---
function hubUrlFor(req) {
  if (publicUrl) return publicUrl;
  return `${req.protocol}://${req.get('host')}`;
}
app.post('/api/me/pair', auth, (req, res) => {
  for (const [c, p] of Object.entries(D.pairCodes)) if (p.exp < now() || p.userId === req.user.id) delete D.pairCodes[c];
  const code = db.humanCode();
  D.pairCodes[code] = { userId: req.user.id, exp: now() + 15 * 60000 };
  db.save();
  const connect = 'LB1.' + Buffer.from(JSON.stringify({ u: hubUrlFor(req), c: code })).toString('base64url');
  const dl = (name) => (fs.existsSync(path.join(__dirname, '..', '..', 'downloads', name)) ? hubUrlFor(req) + '/downloads/' + name : null);
  res.json({ code, connect, expiresAt: now() + 15 * 60000, download: dl('LazyBuyer-Agent.zip'), downloadMac: dl('LazyBuyer-Agent-Mac.zip') });
});
app.post('/api/me/unpair', auth, (req, res) => {
  if (req.user.agent) delete req.user.agent;
  relay.kick(req.user.id);
  db.save();
  res.json({ ok: true });
});

app.post('/agent/pair', wrap(async (req, res) => {
  const code = String((req.body && req.body.code) || '').toUpperCase();
  const p = D.pairCodes[code];
  if (!p || p.exp < now()) throw httpErr(400, 'Код устарел или неверный — возьми новую строку подключения в LazyBuyer');
  const u = D.users[p.userId];
  if (!u) throw httpErr(400, 'Пользователь не найден');
  delete D.pairCodes[code];
  const token = db.rnd(32);
  relay.kick(u.id);
  u.agent = { tokenHash: db.sha(token), host: String(req.body.host || '').slice(0, 80), pairedAt: now(), lastSeen: now() };
  db.audit(u.id, 'agent_paired', { host: u.agent.host });
  db.save();
  res.json({ token, user: { id: u.id, name: u.name } });
}));

// --- проксирование к ПК пользователя ---
function agentOf(req) {
  const a = relay.get(req.user.id);
  if (!a) throw httpErr(503, req.user.agent ? 'Твой ПК не в сети — запусти на нём агента LazyBuyer' : 'Сначала подключи свой ПК', 'agent_offline');
  return a;
}
async function forward(req, res, transform) {
  const a = agentOf(req);
  const r = await a.request(req.method, req.originalUrl, req.method === 'GET' ? undefined : req.body);
  if (transform && r.status === 200) {
    const j = JSON.parse(r.body);
    return res.status(200).json(await transform(j));
  }
  res.status(r.status).type('json').send(r.body);
}

app.get('/api/status', auth, activeOnly, wrap((req, res) => forward(req, res)));

app.get('/api/profiles', auth, activeOnly, wrap((req, res) =>
  forward(req, res, (j) => {
    const u = req.user;
    const byB = profileCache.get(u.id) || {};
    const seen = new Set(j.profiles.map((p) => p.browser));
    for (const b of seen) byB[b] = j.profiles.filter((p) => p.browser === b).sort(order).map((p) => p.id);
    if (req.query.browser && !seen.has(req.query.browser)) byB[req.query.browser] = [];
    profileCache.set(u.id, byB);
    const allowed = allowedKeys(u);
    for (const p of j.profiles) p.locked = !allowed.has(`${p.browser}:${p.id}`);
    j.limit = { max: maxProfiles(u), used: totalProfiles(u.id) };
    return j;
  })
));
const order = (a, b) => (Number(a.serial) || 1e9) - (Number(b.serial) || 1e9) || String(a.name).localeCompare(String(b.name)) || String(a.id).localeCompare(String(b.id));

// ---- импорт аккаунтов из файла/текста/ссылки ----
// нельзя тянуть внутренние адреса (SSRF)
function safePublicUrl(raw) {
  let u;
  try { u = new URL(raw); } catch (_) { throw httpErr(400, 'Неверная ссылка'); }
  if (!/^https?:$/.test(u.protocol)) throw httpErr(400, 'Поддерживаются только http/https ссылки');
  const h = u.hostname.toLowerCase();
  if (h === 'localhost' || /^(127\.|10\.|192\.168\.|169\.254\.|0\.)/.test(h) || /^172\.(1[6-9]|2\d|3[01])\./.test(h) || h.endsWith('.local') || h === '::1' || h === '[::1]') {
    throw httpErr(400, 'Эта ссылка ведёт на внутренний адрес');
  }
  return u;
}
// Google Docs/Sheets → ссылка на экспорт в txt/csv
function googleExport(u) {
  const doc = u.href.match(/docs\.google\.com\/document\/d\/([a-zA-Z0-9_-]+)/);
  if (doc) return `https://docs.google.com/document/d/${doc[1]}/export?format=txt`;
  const sh = u.href.match(/docs\.google\.com\/spreadsheets\/d\/([a-zA-Z0-9_-]+)/);
  if (sh) return `https://docs.google.com/spreadsheets/d/${sh[1]}/export?format=csv`;
  return u.href;
}
app.post('/api/import', auth, activeOnly, wrap(async (req, res) => {
  const { text, fileBase64, fileName, url } = req.body || {};
  let buf, name = fileName || '';
  if (fileBase64) {
    buf = Buffer.from(String(fileBase64), 'base64');
    if (buf.length > 8 * 1024 * 1024) throw httpErr(413, 'Файл больше 8 МБ');
  } else if (url) {
    const target = googleExport(safePublicUrl(url));
    const r = await fetch(target, { redirect: 'follow', signal: AbortSignal.timeout(20000) }).catch((e) => { throw httpErr(400, 'Не удалось скачать файл по ссылке: ' + e.message); });
    if (!r.ok) throw httpErr(400, `Ссылка вернула ошибку ${r.status}. Проверь, что доступ открыт «всем, у кого есть ссылка».`);
    const ab = await r.arrayBuffer();
    buf = Buffer.from(ab);
    if (buf.length > 8 * 1024 * 1024) throw httpErr(413, 'Файл по ссылке больше 8 МБ');
    if (/\/document\/.*export\?format=txt/.test(target)) name = 'import.txt';
    else if (/\/spreadsheets\/.*export\?format=csv/.test(target)) name = 'import.csv';
    else name = (new URL(target).pathname.match(/[^/]+$/) || [''])[0];
  } else if (text) {
    buf = Buffer.from(String(text), 'utf8');
    name = name || 'paste.txt';
  } else {
    throw httpErr(400, 'Пусто: вставь текст, прикрепи файл или дай ссылку');
  }
  let accounts = [];
  try { accounts = parseFile(buf, name); } catch (e) { throw httpErr(400, 'Не получилось разобрать файл: ' + e.message); }
  // усечём куки до фейсбучных/инстаграмных, чтобы не гонять мегабайты и не слать лишнее
  const KEEP = /facebook|instagram|fbcdn|meta\.com/i;
  for (const a of accounts) {
    const fb = a.cookies.filter((c) => KEEP.test(c.domain));
    a.cookies = (fb.length ? fb : a.cookies).slice(0, 60);
  }
  res.json({ accounts, count: accounts.length });
}));

app.post('/api/b/:browser/profiles', auth, activeOnly, wrap(async (req, res) => {
  const max = maxProfiles(req.user);
  if (max && totalProfiles(req.user.id) >= max) throw httpErr(402, `Лимит тарифа — ${max} ${plural(max, 'профиль', 'профиля', 'профилей')}. Обнови тариф, чтобы добавить ещё.`, 'limit');
  await forward(req, res);
}));
app.all('/api/b/*', auth, activeOnly, wrap(async (req, res) => {
  const m = req.path.match(/^\/api\/b\/([^/]+)\/profiles\/([^/]+)/);
  if (m && req.method !== 'DELETE') {
    const key = `${m[1]}:${decodeURIComponent(m[2])}`;
    if (maxProfiles(req.user) && !allowedKeys(req.user).has(key)) throw httpErr(402, 'Этот профиль за пределами тарифа', 'limit');
  }
  await forward(req, res);
}));

// ---------------- админка ----------------
const A = express.Router();
A.use(auth, adminOnly);

const online = (u) => u.lastSeen && now() - u.lastSeen < 90000;
function userRow(u) {
  const a = access(u);
  const plan = planById(u.plan);
  const ag = relay.get(u.id);
  return {
    id: u.id,
    name: u.name || '',
    username: u.username || '',
    plan: u.plan,
    planName: plan ? plan.name : '—',
    planUntil: u.planUntil || null,
    active: a.active,
    reason: a.reason,
    online: !!online(u),
    agentOnline: !!ag,
    agentHost: (ag && ag.meta.host) || (u.agent && u.agent.host) || '',
    paired: !!(u.agent && u.agent.tokenHash),
    createdAt: u.createdAt,
    lastSeen: u.lastSeen || null,
    banned: !!u.banned,
    free: !!u.free,
    invite: u.invite || '',
    admin: isAdmin(u.id),
    profiles: totalProfiles(u.id),
    note: u.note || '',
  };
}

A.get('/stats', (req, res) => {
  const users = Object.values(D.users);
  const day = 86400000;
  const byPlan = {};
  for (const u of users) if (access(u).active) byPlan[u.plan] = (byPlan[u.plan] || 0) + 1;
  res.json({
    users: users.length,
    online: users.filter(online).length,
    agentsOnline: relay.onlineCount,
    newToday: users.filter((u) => now() - u.createdAt < day).length,
    newWeek: users.filter((u) => now() - u.createdAt < 7 * day).length,
    active: users.filter((u) => access(u).active).length,
    expired: users.filter((u) => access(u).reason === 'expired').length,
    expiringSoon: users.filter((u) => u.planUntil && u.planUntil > now() && u.planUntil - now() < 3 * day).length,
    banned: users.filter((u) => u.banned).length,
    freeUsed: freeUsed(),
    freeSlots: D.settings.freeSlots,
    byPlan: D.plans.map((p) => ({ id: p.id, name: p.name, count: byPlan[p.id] || 0 })),
    recent: users.sort((a, b) => b.createdAt - a.createdAt).slice(0, 5).map(userRow),
    publicUrl,
  });
});

A.get('/users', (req, res) => {
  const q = String(req.query.q || '').toLowerCase().replace(/^@/, '');
  const f = req.query.filter || 'all';
  let list = Object.values(D.users).map(userRow);
  if (q) list = list.filter((u) => [u.id, u.name, u.username, u.invite, u.agentHost].some((v) => String(v).toLowerCase().includes(q)));
  const filters = {
    online: (u) => u.online,
    active: (u) => u.active,
    expired: (u) => u.reason === 'expired' || u.reason === 'no_plan',
    banned: (u) => u.banned,
    noagent: (u) => !u.paired,
    free: (u) => u.free,
  };
  if (filters[f]) list = list.filter(filters[f]);
  list.sort((a, b) => (b.online - a.online) || (b.lastSeen || 0) - (a.lastSeen || 0));
  const page = Math.max(0, Number(req.query.page) || 0);
  res.json({ total: list.length, users: list.slice(page * 50, page * 50 + 50) });
});

const userOr404 = (req) => {
  const u = D.users[req.params.id];
  if (!u) throw httpErr(404, 'Пользователь не найден');
  return u;
};

A.get('/users/:id', wrap((req, res) => {
  const u = userOr404(req);
  res.json({ user: userRow(u), log: D.log.filter((l) => String(l.actor) === String(u.id) || (l.details && String(l.details.user) === String(u.id))).slice(0, 30) });
}));

A.post('/users/:id/plan', wrap((req, res) => {
  const u = userOr404(req);
  const { plan, days, mode } = req.body || {};
  if (!planById(plan)) throw httpErr(400, 'Нет такого тарифа');
  const d = Number(days) || 0;
  if (mode === 'extend' && u.plan === plan && d) {
    u.planUntil = Math.max(now(), u.planUntil || now()) + d * 86400000;
  } else {
    u.planUntil = d ? now() + d * 86400000 : null;
  }
  u.plan = plan;
  db.audit(req.user.id, 'plan_set', { user: u.id, plan, days: d, mode });
  db.save();
  const p = planById(plan);
  if (bot) bot.send(u.id, `🎁 Тебе выдан тариф ${p.name}${u.planUntil ? ' до ' + new Date(u.planUntil).toLocaleDateString('ru-RU') : ' без срока'}.`).catch(() => {});
  res.json({ ok: true, user: userRow(u) });
}));

A.post('/users/:id/ban', wrap((req, res) => {
  const u = userOr404(req);
  if (isAdmin(u.id)) throw httpErr(400, 'Нельзя заблокировать админа');
  u.banned = !!(req.body && req.body.banned);
  if (u.banned) relay.kick(u.id, 4001);
  db.audit(req.user.id, u.banned ? 'ban' : 'unban', { user: u.id });
  db.save();
  res.json({ ok: true, user: userRow(u) });
}));

A.post('/users/:id/unpair', wrap((req, res) => {
  const u = userOr404(req);
  delete u.agent;
  relay.kick(u.id);
  db.audit(req.user.id, 'agent_unpaired', { user: u.id });
  db.save();
  res.json({ ok: true, user: userRow(u) });
}));

A.post('/users/:id/note', wrap((req, res) => {
  const u = userOr404(req);
  u.note = String((req.body && req.body.note) || '').slice(0, 1000);
  db.save();
  res.json({ ok: true });
}));

A.post('/users/:id/message', wrap(async (req, res) => {
  const u = userOr404(req);
  const text = String((req.body && req.body.text) || '').trim();
  if (!text) throw httpErr(400, 'Пустое сообщение');
  if (!bot) throw httpErr(400, 'Бот не запущен');
  await bot.send(u.id, text);
  res.json({ ok: true });
}));

// инвайты
A.get('/invites', (req, res) => {
  const list = Object.values(D.invites).sort((a, b) => b.createdAt - a.createdAt);
  res.json({ invites: list, freeUsed: freeUsed(), freeSlots: D.settings.freeSlots, botUsername: bot && bot.username });
});
A.post('/invites', wrap((req, res) => {
  const b = req.body || {};
  if (!planById(b.plan)) throw httpErr(400, 'Нет такого тарифа');
  const count = Math.min(200, Math.max(1, Number(b.count) || 1));
  const created = [];
  for (let i = 0; i < count; i++) {
    let code = b.code && count === 1 ? String(b.code).toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 24) : db.humanCode();
    if (!code || D.invites[code]) code = db.humanCode();
    D.invites[code] = {
      code,
      plan: b.plan,
      days: Number(b.days) || 0,
      maxUses: Math.max(0, Number(b.maxUses) || 0),
      uses: 0,
      free: b.free !== false,
      note: String(b.note || '').slice(0, 200),
      createdAt: now(),
      disabled: false,
    };
    created.push(D.invites[code]);
  }
  db.audit(req.user.id, 'invites_created', { count, plan: b.plan });
  db.save();
  res.json({ ok: true, invites: created });
}));
A.post('/invites/:code/toggle', wrap((req, res) => {
  const inv = D.invites[req.params.code];
  if (!inv) throw httpErr(404, 'Нет такого кода');
  inv.disabled = !inv.disabled;
  db.save();
  res.json({ ok: true, invite: inv });
}));
A.delete('/invites/:code', wrap((req, res) => {
  delete D.invites[req.params.code];
  db.save();
  res.json({ ok: true });
}));

// тарифы
A.get('/plans', (req, res) => res.json({ plans: D.plans }));
A.put('/plans', wrap((req, res) => {
  const plans = (req.body && req.body.plans) || [];
  if (!Array.isArray(plans) || !plans.length) throw httpErr(400, 'Нужен хотя бы один тариф');
  const ids = new Set();
  D.plans = plans.map((p) => {
    const id = String(p.id || '').toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 20);
    if (!id || ids.has(id)) throw httpErr(400, `Неверный или повторный ID тарифа: «${p.id}»`);
    ids.add(id);
    return {
      id,
      name: String(p.name || id).slice(0, 40),
      maxProfiles: Math.max(0, Number(p.maxProfiles) || 0),
      periodDays: Math.max(0, Number(p.periodDays) || 0),
      priceStars: Math.max(0, Number(p.priceStars) || 0),
      priceUsd: Math.max(0, Number(p.priceUsd) || 0),
      public: !!p.public,
      note: String(p.note || '').slice(0, 200),
    };
  });
  db.audit(req.user.id, 'plans_updated', {});
  db.save();
  res.json({ ok: true, plans: D.plans });
}));

// настройки
A.get('/settings', (req, res) => res.json({ settings: D.settings }));
A.put('/settings', wrap((req, res) => {
  const b = req.body || {};
  if (b.freeSlots !== undefined) D.settings.freeSlots = Math.max(0, Number(b.freeSlots) || 0);
  if (b.registrationOpen !== undefined) D.settings.registrationOpen = !!b.registrationOpen;
  if (b.adminContact !== undefined) D.settings.adminContact = String(b.adminContact).trim().slice(0, 100);
  db.save();
  res.json({ ok: true, settings: D.settings });
}));

// рассылка
A.post('/broadcast', wrap(async (req, res) => {
  const text = String((req.body && req.body.text) || '').trim();
  const seg = (req.body && req.body.segment) || 'all';
  if (!text) throw httpErr(400, 'Пустое сообщение');
  if (!bot) throw httpErr(400, 'Бот не запущен');
  const users = Object.values(D.users).filter((u) => !u.banned && (seg === 'all' || (seg === 'active' && access(u).active) || (seg === 'expired' && !access(u).active) || (seg === 'online' && online(u))));
  db.audit(req.user.id, 'broadcast', { segment: seg, count: users.length });
  res.json({ ok: true, queued: users.length });
  let ok = 0;
  for (const u of users) {
    try {
      await bot.send(u.id, text);
      ok++;
    } catch (_) {}
    await new Promise((r) => setTimeout(r, 40));
  }
  bot.send(req.user.id, `📣 Рассылка завершена: доставлено ${ok} из ${users.length}`).catch(() => {});
}));

A.get('/log', (req, res) => res.json({ log: D.log.slice(0, 200) }));

app.use('/api/admin', A);

// вход в веб-админку по одноразовой ссылке из бота
app.post('/api/admin-link', wrap((req, res) => {
  const t = String((req.body && req.body.t) || '');
  const l = adminLinks.get(t);
  adminLinks.delete(t);
  if (!l || l.exp < now() || !isAdmin(l.userId)) throw httpErr(401, 'Ссылка устарела — отправь боту /admin ещё раз');
  res.json({ token: sessions.create(l.userId) });
}));

// ---------------- WebSocket: агенты и «живой экран» ----------------
const server = http.createServer(app);
const wssAgent = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 * 1024, perMessageDeflate: false });
const wssView = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });

server.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/agent') wssAgent.handleUpgrade(req, socket, head, (ws) => onAgent(ws, url));
  else if (url.pathname === '/ws') wssView.handleUpgrade(req, socket, head, (ws) => onViewer(ws, url));
  else socket.destroy();
});

function onAgent(ws, url) {
  const h = db.sha(url.searchParams.get('token') || '');
  const u = Object.values(D.users).find((x) => x.agent && x.agent.tokenHash === h);
  if (!u) return ws.close(4003, 'unknown agent');
  if (u.banned) return ws.close(4001, 'banned');
  const conn = relay.attach(ws, u.id, { host: u.agent.host });
  conn.onHello = (meta) => {
    u.agent.host = meta.host || u.agent.host;
    u.agent.version = meta.version;
    u.agent.lastSeen = now();
    db.save();
  };
  ws.on('close', () => {
    if (u.agent) u.agent.lastSeen = now();
    db.save();
  });
}

function onViewer(ws, url) {
  const s = sessions.check(url.searchParams.get('token'));
  const u = s && D.users[s.userId];
  const fail = (text, code = 4002) => {
    try {
      ws.send(JSON.stringify({ t: 'error', text }));
    } catch (_) {}
    ws.close(code);
  };
  if (!u) return ws.close(4001, 'unauthorized');
  if (!access(u).active) return fail('Подписка не активна');
  const a = relay.get(u.id);
  if (!a) return fail('Твой ПК не в сети — запусти агента LazyBuyer');
  const browser = url.searchParams.get('browser');
  const profile = url.searchParams.get('profile');
  if (maxProfiles(u) && !allowedKeys(u).has(`${browser}:${profile}`)) return fail('Этот профиль за пределами тарифа');
  touch(u);
  const q = new URLSearchParams({ browser, profile, w: url.searchParams.get('w') || '1280', q: url.searchParams.get('q') || '60', aspect: url.searchParams.get('aspect') || '1.9' });
  if ((u.settings || {}).hiddenProfiles) q.set('hidden', '1');
  a.stream('/ws?' + q.toString(), ws);
}

// ---------------- запуск ----------------
server.listen(cfg.port, cfg.host, async () => {
  console.log(`✅ LazyBuyer Hub: http://${cfg.host}:${cfg.port}`);
  console.log(`   Пользователей: ${Object.keys(D.users).length} · бесплатных мест занято: ${freeUsed()}/${D.settings.freeSlots}`);

  if (!cfg.noBot) {
    bot = new Bot(cfg.botToken, {
      isAdmin,
      adminIds: cfg.adminIds,
      isRegistered: (id) => !!D.users[id],
      adminLink: (userId) => {
        const t = db.rnd(16);
        adminLinks.set(t, { userId, exp: now() + 10 * 60000 });
        return `${publicUrl}/admin.html#t=${t}`;
      },
    });
    try {
      await bot.start();
    } catch (e) {
      console.error('❌', e.message);
      bot = null;
    }
  }

  if (!publicUrl && !cfg.noTunnel) {
    try {
      console.log('   Поднимаю Cloudflare Tunnel…');
      const t = await startQuickTunnel(cfg.cloudflared, cfg.port, (u) => {
        publicUrl = u;
        if (bot) bot.setUrl(u);
      });
      publicUrl = t.url;
    } catch (e) {
      console.error('❌', e.message);
    }
  }
  if (publicUrl) {
    console.log(`🌍 Публичный адрес: ${publicUrl}`);
    if (bot) setTimeout(() => bot.setUrl(publicUrl), 3000);
  }

  // Агент для ПК, на котором стоит сам сервер (профили админа работают сразу, без сопряжения)
  if (cfg.localAgent && cfg.adminIds.length) {
    const adminId = cfg.adminIds[0];
    const u = ensureAdminUser({ id: adminId });
    const file = path.join(path.dirname(db.FILE), 'local-agent.json');
    let token;
    try {
      token = JSON.parse(fs.readFileSync(file, 'utf8')).token;
    } catch (_) {}
    if (!token || !u.agent || u.agent.tokenHash !== db.sha(token)) {
      token = db.rnd(32);
      u.agent = { tokenHash: db.sha(token), host: os.hostname(), pairedAt: now(), lastSeen: now() };
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify({ token }), { mode: 0o600 });
      db.save();
    }
    console.log('   Антидетекты на этом ПК (твой аккаунт):');
    const { runAgent } = require('../agent');
    runAgent({ hubUrl: `http://127.0.0.1:${cfg.port}`, token, host: os.hostname(), log: (m) => console.log('  ', m) }).catch((e) => console.error('❌ Локальный агент:', e.message));
  }
  if (publicUrl) console.log('📱 Открой бота в Telegram и нажми «LazyBuyer». Админка: команда /admin в боте.');
});

module.exports = { app, server };
