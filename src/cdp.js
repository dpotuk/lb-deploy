const WebSocket = require('ws');
const { EventEmitter } = require('events');

/** Минимальный клиент Chrome DevTools Protocol (с flatten-сессиями) */
class CDP extends EventEmitter {
  constructor(url) {
    super();
    this.url = url;
    this.id = 0;
    this.pending = new Map();
    this.closed = false;
  }

  connect() {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.url, { perMessageDeflate: false, maxPayload: 256 * 1024 * 1024 });
      this.ws = ws;
      ws.once('open', () => resolve(this));
      ws.once('error', (e) => {
        if (!this.closed) reject(e);
      });
      ws.on('message', (raw) => {
        let msg;
        try {
          msg = JSON.parse(raw.toString());
        } catch (_) {
          return;
        }
        if (msg.id !== undefined) {
          const p = this.pending.get(msg.id);
          if (!p) return;
          this.pending.delete(msg.id);
          if (msg.error) p.reject(new Error(`${p.method}: ${msg.error.message}`));
          else p.resolve(msg.result);
        } else if (msg.method) {
          this.emit('event', msg.method, msg.params || {}, msg.sessionId);
        }
      });
      ws.on('close', () => {
        this.closed = true;
        for (const p of this.pending.values()) p.reject(new Error('CDP соединение закрыто'));
        this.pending.clear();
        this.emit('close');
      });
    });
  }

  send(method, params = {}, sessionId) {
    if (this.closed || !this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error('CDP соединение закрыто'));
    }
    const id = ++this.id;
    const msg = { id, method, params };
    if (sessionId) msg.sessionId = sessionId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, method });
      this.ws.send(JSON.stringify(msg));
    });
  }

  close() {
    this.closed = true;
    try {
      this.ws.close();
    } catch (_) {}
  }
}

module.exports = CDP;
