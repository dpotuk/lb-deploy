const crypto = require('crypto');

/**
 * Подключения агентов (по одному ПК на пользователя).
 * Через агента hub выполняет HTTP-запросы к движку и пробрасывает WebSocket «живого экрана».
 */
class AgentConn {
  constructor(ws, userId, meta) {
    this.ws = ws;
    this.userId = userId;
    this.meta = meta || {};
    this.pending = new Map();
    this.streams = new Map();
    this.connectedAt = Date.now();
    this.lastBeat = Date.now();
    ws.on('message', (raw) => this.onMessage(raw));
  }

  get alive() {
    return this.ws.readyState === 1;
  }

  send(o) {
    if (this.ws.readyState === 1) this.ws.send(JSON.stringify(o));
  }

  onMessage(raw) {
    let m;
    try {
      m = JSON.parse(raw.toString());
    } catch (_) {
      return;
    }
    this.lastBeat = Date.now();
    if (m.t === 'res') {
      const p = this.pending.get(m.id);
      if (!p) return;
      this.pending.delete(m.id);
      clearTimeout(p.timer);
      p.resolve({ status: m.status, body: m.body });
    } else if (m.t === 'wsm') {
      const c = this.streams.get(m.sid);
      if (c && c.readyState === 1) c.send(m.d);
    } else if (m.t === 'wsc') {
      const c = this.streams.get(m.sid);
      this.streams.delete(m.sid);
      if (c) c.close();
    } else if (m.t === 'hello') {
      this.meta = { ...this.meta, host: m.host, version: m.version, platform: m.platform };
      if (this.onHello) this.onHello(this.meta);
    }
  }

  /** HTTP-запрос к движку на ПК пользователя */
  request(method, path, body, timeout = 180000) {
    return new Promise((resolve, reject) => {
      if (!this.alive) return reject(Object.assign(new Error('ПК не в сети'), { status: 503 }));
      const id = crypto.randomBytes(8).toString('hex');
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(Object.assign(new Error('ПК не ответил вовремя'), { status: 504 }));
      }, timeout);
      this.pending.set(id, { resolve, reject, timer });
      this.send({ t: 'req', id, method, path, body });
    });
  }

  /** Пробросить WebSocket клиента к движку */
  stream(path, clientWs) {
    const sid = crypto.randomBytes(8).toString('hex');
    this.streams.set(sid, clientWs);
    this.send({ t: 'wso', sid, path });
    clientWs.on('message', (d) => this.send({ t: 'wsm', sid, d: d.toString() }));
    clientWs.on('close', () => {
      if (this.streams.delete(sid)) this.send({ t: 'wsc', sid });
    });
    return sid;
  }

  close(code, reason) {
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(Object.assign(new Error('ПК отключился'), { status: 503 }));
    }
    this.pending.clear();
    for (const c of this.streams.values()) {
      try {
        c.send(JSON.stringify({ t: 'error', text: 'ПК отключился от LazyBuyer' }));
        c.close();
      } catch (_) {}
    }
    this.streams.clear();
    try {
      this.ws.close(code, reason);
    } catch (_) {}
  }
}

class Relay {
  constructor() {
    this.agents = new Map(); // userId -> AgentConn
  }

  attach(ws, userId, meta) {
    const old = this.agents.get(userId);
    if (old && old.ws !== ws) old.close(4000, 'replaced');
    const conn = new AgentConn(ws, userId, meta);
    this.agents.set(userId, conn);
    ws.on('close', () => {
      if (this.agents.get(userId) === conn) {
        this.agents.delete(userId);
        conn.close();
      }
    });
    return conn;
  }

  get(userId) {
    const a = this.agents.get(userId);
    return a && a.alive ? a : null;
  }

  kick(userId, code = 4003) {
    const a = this.agents.get(userId);
    if (a) a.close(code, 'revoked');
    this.agents.delete(userId);
  }

  get onlineCount() {
    let n = 0;
    for (const a of this.agents.values()) if (a.alive) n++;
    return n;
  }
}

module.exports = { Relay };
