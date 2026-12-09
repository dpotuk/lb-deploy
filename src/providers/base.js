const { spawn } = require('child_process');

/**
 * Базовый класс «антидетект-браузера».
 * Каждый провайдер умеет: проверить, запущена ли программа; отдать список профилей;
 * сказать, какие профили открыты; запустить профиль (вернуть CDP ws-адрес); закрыть профиль.
 *
 * Профиль в общем формате:
 *   { id, serial, name, group, remark, ip, country, tags: [] }
 */
class Provider {
  constructor({ id, label, color, baseUrl, token, exePath, minInterval = 0 }) {
    this.id = id;
    this.label = label;
    this.color = color;
    this.baseUrl = (baseUrl || '').replace(/\/+$/, '');
    this.token = token || '';
    this.exePath = exePath || '';
    this.minInterval = minInterval;
    this.queue = Promise.resolve();
    this.lastCall = 0;
    this.cache = null;
    this.cacheAt = 0;
    this.lastError = '';
    this.wsCache = new Map(); // profileId -> ws (для браузеров без «list running»)
  }

  /**
   * Вход в антидетект с телефона.
   * mode: 'none' — ничего не нужно; 'optional' — ключ по желанию; 'required' — без токена не видно профилей.
   */
  get auth() {
    return { mode: 'none', label: '', help: '' };
  }

  /** Подставить токен (введённый с телефона или из .env) */
  setToken(token) {
    this.token = (token || '').trim();
    this.cache = null;
    this.cacheAt = 0;
  }

  /** Проверить, что токен рабочий (бросает ошибку, если нет) */
  async verify() {
    this.cache = null;
    await this.profiles({ force: true });
  }

  /** Что нужно настроить, чтобы список профилей работал (null — всё ок) */
  setupHint() {
    return this.auth.mode === 'required' && !this.token ? 'Нужно войти: вставь API-токен' : null;
  }

  // ---------- HTTP ----------
  async http(url, { method = 'GET', headers = {}, body, timeout = 30000, raw = false, limited = true } = {}) {
    const run = async () => {
      if (limited && this.minInterval) {
        const wait = this.lastCall + this.minInterval - Date.now();
        if (wait > 0) await sleep(wait);
        this.lastCall = Date.now();
      }
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), timeout);
      try {
        const h = { ...headers };
        if (body !== undefined && !h['Content-Type']) h['Content-Type'] = 'application/json';
        const res = await fetch(url, {
          method,
          headers: h,
          body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
          signal: ctrl.signal,
        });
        const text = await res.text();
        if (raw) return { status: res.status, text };
        let json;
        try {
          json = JSON.parse(text);
        } catch (_) {
          throw new Error(`${this.label}: ответ не JSON (HTTP ${res.status}): ${text.slice(0, 160)}`);
        }
        if (res.status >= 400 && json && typeof json === 'object') json.__status = res.status;
        return json;
      } catch (e) {
        if (e.name === 'AbortError') throw new Error(`${this.label}: нет ответа (таймаут)`);
        if (/ECONNREFUSED|fetch failed/i.test(e.message + (e.cause ? e.cause.code : ''))) {
          throw new Error(`${this.label} не запущен или выключен Local API (${new URL(url).host})`);
        }
        throw e;
      } finally {
        clearTimeout(t);
      }
    };
    if (!limited || !this.minInterval) return run();
    const p = this.queue.then(run, run);
    this.queue = p.catch(() => {});
    return p;
  }

  /** Отвечает ли локальный API вообще (любой HTTP-ответ = программа запущена) */
  async ping(path = '/') {
    try {
      await this.http(this.baseUrl + path, { timeout: 2000, raw: true, limited: false });
      return true;
    } catch (_) {
      return false;
    }
  }

  async status() {
    return this.ping();
  }

  // ---------- кэш профилей ----------
  async profiles({ force = false } = {}) {
    if (!force && this.cache && Date.now() - this.cacheAt < 30000) return this.cache;
    this.cache = await this.listProfiles();
    this.cacheAt = Date.now();
    return this.cache;
  }

  async listProfiles() {
    return [];
  }

  /** Set(profileId) открытых профилей */
  async openSet() {
    const s = new Set();
    for (const [id, ws] of this.wsCache) if (await wsAlive(ws)) s.add(id);
    else this.wsCache.delete(id);
    return s;
  }

  /** Что умеет модуль: создание/редактирование/удаление, свои поля для куки и аккаунта */
  get caps() {
    return { create: false, edit: false, delete: false, nativeCookies: false, nativeAccount: false, os: ['windows'], groupsLabel: 'Группа', tags: true };
  }

  /** Группы/папки: [{id, name}] */
  async groups() {
    return [];
  }

  async createProfile(_input) {
    throw new Error(`${this.label}: создание профилей пока не поддерживается`);
  }

  async updateProfile(_id, _input) {
    throw new Error(`${this.label}: редактирование пока не поддерживается`);
  }

  async deleteProfile(_id) {
    throw new Error(`${this.label}: удаление пока не поддерживается`);
  }

  invalidate() {
    this.cache = null;
    this.cacheAt = 0;
  }

  async start(_id) {
    throw new Error('not implemented');
  }

  async stop(_id) {
    throw new Error('not implemented');
  }

  launchApp() {
    if (!this.exePath) throw new Error(`Путь к ${this.label} не задан в .env`);
    const child = spawn(this.exePath, [], { detached: true, stdio: 'ignore' });
    child.on('error', (e) => console.error(`[${this.id}] не удалось запустить:`, e.message));
    child.unref();
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** По порту remote-debugging получить browser ws-адрес (с ожиданием, пока браузер поднимется) */
async function wsFromPort(port, { host = '127.0.0.1', tries = 30 } = {}) {
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(`http://${host}:${port}/json/version`, { signal: AbortSignal.timeout(2000) });
      const j = await r.json();
      if (j.webSocketDebuggerUrl) return j.webSocketDebuggerUrl.replace('ws://localhost', 'ws://127.0.0.1');
    } catch (_) {}
    await sleep(500);
  }
  throw new Error(`Браузер не открыл порт отладки ${port}`);
}

/** Жив ли браузер по ws-адресу */
async function wsAlive(ws) {
  try {
    const u = new URL(ws);
    const r = await fetch(`http://${u.host}/json/version`, { signal: AbortSignal.timeout(1500) });
    return r.ok;
  } catch (_) {
    return false;
  }
}

const str = (v) => (v === undefined || v === null ? '' : String(v));

module.exports = { Provider, wsFromPort, wsAlive, sleep, str };
