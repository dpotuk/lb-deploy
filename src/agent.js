/**
 * Агент LazyBuyer — ставится на ПК пользователя рядом с антидетектами.
 * 1) Запускает локальный движок (engine.js).
 * 2) Сам подключается к серверу LazyBuyer (hub) по WebSocket — входящие порты открывать не нужно.
 * 3) Выполняет запросы из мини-аппа и транслирует «живой экран».
 *
 * Первый запуск: вставь «строку подключения» из LazyBuyer (Настройки → Мой ПК).
 */
const path = require('path');
const fs = require('fs');
const os = require('os');
const readline = require('readline');
const WebSocket = require('ws');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const { startEngine } = require('./engine');

const VERSION = '1.0.0';
const DATA = path.join(__dirname, '..', 'data');
const FILE = path.join(DATA, 'agent.json');

/** Строка подключения: "LB1." + base64url(JSON {u: hubUrl, c: code}) */
function parseConnectString(s) {
  s = String(s || '').trim();
  const m = s.match(/LB1\.([A-Za-z0-9_-]+)/);
  if (!m) throw new Error('Это не строка подключения LazyBuyer (она начинается с LB1.)');
  let j = {};
  try {
    j = JSON.parse(Buffer.from(m[1], 'base64url').toString('utf8'));
  } catch (_) {}
  if (!j.u || !j.c) throw new Error('Строка подключения повреждена — скопируй её из LazyBuyer целиком');
  return { hubUrl: j.u.replace(/\/+$/, ''), code: j.c };
}

async function pair(connectString) {
  const { hubUrl, code } = parseConnectString(connectString);
  const r = await fetch(hubUrl + '/agent/pair', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code, host: os.hostname(), platform: process.platform, version: VERSION }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `Сервер ответил ${r.status}`);
  const conf = { hubUrl, token: j.token, user: j.user, pairedAt: new Date().toISOString() };
  fs.mkdirSync(DATA, { recursive: true });
  fs.writeFileSync(FILE, JSON.stringify(conf, null, 2), { mode: 0o600 });
  return conf;
}

/**
 * Подключение к hub. Возвращает объект с stop().
 * opts: { hubUrl, token, engine?, log?, onRevoked? }
 */
async function runAgent({ hubUrl, token, engine, log = console.log, onRevoked, host = os.hostname() }) {
  engine = engine || (await startEngine({ log }));
  const base = `http://127.0.0.1:${engine.port}`;
  const wsBase = `ws://127.0.0.1:${engine.port}`;
  const headers = { 'x-engine-secret': engine.secret };
  let ws = null;
  let stopped = false;
  let attempt = 0;
  const streams = new Map(); // sid -> локальный WebSocket к движку

  const send = (o) => {
    if (ws && ws.readyState === 1) ws.send(JSON.stringify(o));
  };

  async function handleReq(m) {
    try {
      const r = await fetch(base + m.path, {
        method: m.method || 'GET',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: m.body !== undefined && m.method !== 'GET' ? JSON.stringify(m.body) : undefined,
        signal: AbortSignal.timeout(170000),
      });
      send({ t: 'res', id: m.id, status: r.status, body: await r.text() });
    } catch (e) {
      send({ t: 'res', id: m.id, status: 502, body: JSON.stringify({ error: 'Агент: ' + e.message }) });
    }
  }

  function openStream(m) {
    const local = new WebSocket(wsBase + m.path, { headers, maxPayload: 64 * 1024 * 1024 });
    streams.set(m.sid, local);
    const queue = [];
    local.on('open', () => queue.splice(0).forEach((d) => local.send(d)));
    local.on('message', (d) => send({ t: 'wsm', sid: m.sid, d: d.toString() }));
    local.on('close', () => {
      streams.delete(m.sid);
      send({ t: 'wsc', sid: m.sid });
    });
    local.on('error', () => {});
    local.queue = queue;
  }

  function connect() {
    if (stopped) return;
    const url = hubUrl.replace(/^http/, 'ws') + '/agent?token=' + encodeURIComponent(token);
    ws = new WebSocket(url, { maxPayload: 64 * 1024 * 1024, perMessageDeflate: false });
    ws.on('open', () => {
      attempt = 0;
      send({ t: 'hello', version: VERSION, host, platform: process.platform });
      log(`🔗 Подключён к LazyBuyer (${hubUrl})`);
    });
    ws.on('message', (raw) => {
      let m;
      try {
        m = JSON.parse(raw.toString());
      } catch (_) {
        return;
      }
      if (m.t === 'req') handleReq(m);
      else if (m.t === 'wso') openStream(m);
      else if (m.t === 'wsm') {
        const l = streams.get(m.sid);
        if (!l) return;
        if (l.readyState === 1) l.send(m.d);
        else if (l.readyState === 0) l.queue.push(m.d);
      } else if (m.t === 'wsc') {
        const l = streams.get(m.sid);
        if (l) l.close();
      } else if (m.t === 'ping') send({ t: 'pong' });
    });
    ws.on('close', (code) => {
      for (const l of streams.values()) l.close();
      streams.clear();
      if (stopped) return;
      if (code === 4003) {
        log('⛔ Этот ПК отключён от аккаунта (или подключён заново на другом). Нужна новая строка подключения.');
        stopped = true;
        if (onRevoked) onRevoked();
        return;
      }
      attempt++;
      const wait = Math.min(30000, 1000 * 2 ** Math.min(attempt, 5));
      if (attempt === 1 || attempt % 5 === 0) log(`⚠️  Нет связи с LazyBuyer, пробую снова… (${hubUrl})`);
      if (attempt === 6) log('   Если сервер переехал на новый адрес — вставь сюда новую строку подключения из LazyBuyer.');
      setTimeout(connect, wait);
    });
    ws.on('error', () => {});
  }
  connect();
  const ping = setInterval(() => send({ t: 'beat' }), 25000);

  return {
    engine,
    stop() {
      stopped = true;
      clearInterval(ping);
      try {
        ws.close();
      } catch (_) {}
    },
  };
}

// ---------------- запуск из консоли ----------------
async function cli() {
  console.log('🛋  LazyBuyer Agent ' + VERSION);
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const ask = (q) => new Promise((r) => rl.question(q, r));

  let conf = null;
  try {
    conf = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  } catch (_) {}

  const fromArg = process.argv[2] || process.env.LB_CONNECT;
  while (!conf || fromArg) {
    const s = fromArg || (await ask('\nВставь строку подключения из LazyBuyer (Настройки → Мой ПК) и нажми Enter:\n> '));
    try {
      conf = await pair(s);
      console.log(`✅ ПК подключён к аккаунту ${conf.user ? conf.user.name : ''}`);
      break;
    } catch (e) {
      console.log('❌ ' + e.message);
      if (fromArg) process.exit(1);
    }
  }

  console.log('\nАнтидетекты на этом ПК:');
  let agent = await runAgent({
    hubUrl: conf.hubUrl,
    token: conf.token,
    onRevoked: () => {
      try {
        fs.unlinkSync(FILE);
      } catch (_) {}
      console.log('Перезапусти агента и вставь новую строку подключения.');
    },
  });

  // В любой момент можно вставить новую строку (если сервер сменил адрес)
  rl.on('line', async (line) => {
    if (!/LB1\./.test(line)) return;
    try {
      const c = await pair(line);
      agent.stop();
      agent = await runAgent({ hubUrl: c.hubUrl, token: c.token, engine: agent.engine });
    } catch (e) {
      console.log('❌ ' + e.message);
    }
  });
  console.log('\nНе закрывай это окно — пока оно открыто, твои профили доступны в Telegram.');
}

if (require.main === module) cli().catch((e) => {
  console.error('❌', e.message);
  process.exit(1);
});

module.exports = { runAgent, pair, parseConnectString, VERSION };
