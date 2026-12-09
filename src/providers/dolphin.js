const { Provider, wsFromPort, wsAlive, str } = require('./base');
const { accountNote } = require('../formats');

/**
 * Dolphin{anty}
 *  - Local API (http://127.0.0.1:3001): запуск/остановка профиля
 *  - Remote API (https://dolphin-anty-api.com): список профилей — нужен API-токен из панели Dolphin
 */
class Dolphin extends Provider {
  constructor(o) {
    super({ id: 'dolphin', label: 'Dolphin Anty', color: '#00b386', ...o });
    this.cloud_ = (process.env.DOLPHIN_CLOUD_URL || 'https://dolphin-anty-api.com').replace(/\/+$/, '');
    this.loggedIn = false;
  }

  get auth() {
    return {
      mode: 'required',
      label: 'API-токен Dolphin{anty}',
      help: 'Открой dolphin-anty.com/panel → раздел API → «Создать токен», скопируй и вставь сюда.',
    };
  }

  setToken(t) {
    super.setToken(t);
    this.loggedIn = false;
  }

  async verify() {
    if (!this.token) throw new Error('Вставь токен');
    await super.verify();
    // авторизуем и локальное приложение (нужно для запуска профилей через API)
    await this.login().catch((e) => {
      throw new Error('Токен принят облаком, но Dolphin на ПК не принял вход: ' + e.message);
    });
  }

  async status() {
    return this.ping('/v1.0/browser_profiles');
  }

  /** Авторизовать локальный API токеном (нужно один раз после запуска Dolphin) */
  async login() {
    if (this.loggedIn || !this.token) return;
    const j = await this.http(this.baseUrl + '/v1.0/auth/login-with-token', { method: 'POST', body: { token: this.token }, timeout: 15000 });
    if (j && j.success !== false) this.loggedIn = true;
  }

  /** Ошибка API Dolphin в читаемом виде */
  apiError(j) {
    const pick = (v) => (v && typeof v === 'object' ? JSON.stringify(v) : str(v));
    const why = pick(j.error || j.message || j.errors || j.errorObject) || JSON.stringify(j).slice(0, 200);
    if (j.__status === 401) return new Error(`Dolphin: токен не подошёл — скопируй его целиком заново (HTTP 401: ${why.slice(0, 200)})`);
    return new Error(`Dolphin ответил ошибкой (HTTP ${j.__status || 200}): ${why.slice(0, 300)}`);
  }

  /**
   * Список профилей. С осени 2026 Dolphin отдаёт его через GET /browser_profiles/list-cursor (постранично по курсору),
   * старый GET /browser_profiles?page= отвечает 410. Поддерживаем оба варианта.
   */
  async fetchAllProfiles() {
    const H = { headers: { Authorization: `Bearer ${this.token}` } };
    const items = (j) => [j.data, j.items, j.browserProfiles, j.profiles, j.data && j.data.items, j.data && j.data.data].find(Array.isArray);
    const nextOf = (j) => {
      const m = j.meta || j.pagination || (j.data && !Array.isArray(j.data) ? j.data : {}) || {};
      return j.nextCursor || j.next_cursor || j.cursor && j.cursor.next || m.nextCursor || m.next_cursor || m.cursor || null;
    };
    const all = [];
    const seen = new Set();
    let cursor = null;
    for (let i = 0; i < 200; i++) {
      const q = new URLSearchParams({ limit: '100' });
      if (cursor) q.set('cursor', cursor);
      const j = await this.http(`${this.cloud_}/browser_profiles/list-cursor?${q}`, H);
      if (i === 0 && (j.__status === 404 || j.__status === 405)) return this.fetchAllProfilesLegacy(H, items);
      const list = items(j);
      if (!list) throw this.apiError(j);
      for (const p of list) if (!seen.has(p.id)) { seen.add(p.id); all.push(p); }
      const next = nextOf(j);
      if (!next || !list.length || next === cursor) break;
      cursor = String(next);
    }
    return all;
  }

  async fetchAllProfilesLegacy(H, items) {
    const all = [];
    for (let page = 1; page <= 50; page++) {
      const j = await this.http(`${this.cloud_}/browser_profiles?limit=100&page=${page}`, H);
      const list = items(j);
      if (!list) throw this.apiError(j);
      all.push(...list);
      if (!list.length || page >= (j.last_page || 1)) break;
    }
    return all;
  }

  async listProfiles() {
    if (!this.token) return [];
    const all = await this.fetchAllProfiles();
    return all.map((p) => ({
      id: str(p.id),
      serial: '',
      name: str(p.name),
      group: str(p.folder && (p.folder.name || p.folder)) || str(p.mainWebsite),
      remark: notesText(p.notes),
      ip: typeof p.proxy === 'object' && p.proxy ? str(p.proxy.host || p.proxy.ip) : '',
      country: '',
      tags: Array.isArray(p.tags) ? p.tags.map(tagName).filter(Boolean) : [],
      running: p.running === true,
    }));
  }

  get caps() {
    return { create: true, edit: true, delete: true, nativeCookies: false, nativeAccount: false, os: ['windows', 'mac'], groupsLabel: '', tags: true };
  }

  cloudHeaders() {
    return { Authorization: `Bearer ${this.token}` };
  }

  async cloud(method, path, body) {
    const j = await this.http(this.cloud_ + path, { method, body, headers: this.cloudHeaders(), timeout: 30000 });
    if (j.__status >= 400 || j.success === false || j.error) {
      throw new Error('Dolphin: ' + str(j.error || j.message || (j.errors && JSON.stringify(j.errors)) || 'HTTP ' + j.__status).slice(0, 200));
    }
    return j;
  }

  /** Реальный user-agent и WebGL из базы Dolphin (без них профиль создаётся «кривым») */
  async fingerprintParts(platform) {
    const q = `browser_type=anty&platform=${platform}`;
    let ua = '';
    let vendor = '';
    let renderer = '';
    try {
      const j = await this.http(`${this.cloud_}/fingerprints/useragent?${q}`, { headers: this.cloudHeaders() });
      ua = typeof j.data === 'string' ? j.data : findKey(j, /^(useragent|userAgent|value|data)$/, (v) => typeof v === 'string' && v.startsWith('Mozilla')) || '';
    } catch (_) {}
    try {
      const j = await this.http(`${this.cloud_}/fingerprints/webgl?${q}`, { headers: this.cloudHeaders() });
      vendor = findKey(j, /vendor/i, (v) => typeof v === 'string') || '';
      renderer = findKey(j, /renderer/i, (v) => typeof v === 'string') || '';
    } catch (_) {}
    return { ua, vendor, renderer };
  }

  proxyBody(i) {
    if (!i.proxy) return null;
    return { type: i.proxy.type === 'socks4' ? 'socks5' : i.proxy.type, host: i.proxy.host, port: i.proxy.port, login: i.proxy.user, password: i.proxy.pass, name: `${i.proxy.host}:${i.proxy.port}` };
  }

  notesBody(i) {
    const content = [i.notes, accountNote(i)].filter(Boolean).join('\n');
    return { content, color: 'blue', style: 'text', icon: null };
  }

  async createProfile(i) {
    const platform = i.os === 'mac' ? 'macos' : 'windows';
    const fp = await this.fingerprintParts(platform);
    const body = {
      name: i.name,
      tags: i.tags,
      tabs: i.startUrl ? [i.startUrl] : [],
      platform,
      browserType: 'anty',
      mainWebsite: 'facebook',
      useragent: fp.ua ? { mode: 'manual', value: fp.ua } : { mode: 'auto' },
      webrtc: { mode: 'altered', ipAddress: null },
      canvas: { mode: 'real' },
      webgl: { mode: 'real' },
      webglInfo: fp.vendor ? { mode: 'manual', vendor: fp.vendor, renderer: fp.renderer } : { mode: 'auto' },
      clientRect: { mode: 'real' },
      timezone: { mode: 'auto', value: null },
      locale: { mode: 'auto', value: null },
      geolocation: { mode: 'auto', latitude: null, longitude: null },
      cpu: { mode: 'manual', value: 8 },
      memory: { mode: 'manual', value: 8 },
      doNotTrack: false,
      notes: this.notesBody(i),
    };
    const proxy = this.proxyBody(i);
    if (proxy) body.proxy = proxy;
    const j = await this.cloud('POST', '/browser_profiles', body);
    this.invalidate();
    const id = str(j.browserProfileId || (j.data && j.data.id) || j.id);
    if (!id) throw new Error('Dolphin не вернул ID нового профиля');
    return id;
  }

  async updateProfile(id, i) {
    const body = {};
    if (i.name) body.name = i.name;
    body.notes = this.notesBody(i);
    body.tags = i.tags;
    if (i.proxyRaw) body.proxy = this.proxyBody(i);
    await this.cloud('PATCH', `/browser_profiles/${encodeURIComponent(id)}`, body);
    this.invalidate();
  }

  async deleteProfile(id) {
    await this.cloud('DELETE', `/browser_profiles/${encodeURIComponent(id)}?forceDelete=1`);
    this.invalidate();
  }

  async start(id, { headless = false } = {}) {
    this.lastStartReused = false;
    const cached = this.wsCache.get(id);
    if (cached && (await wsAlive(cached))) {
      this.lastStartReused = true;
      return cached;
    }
    const hq = headless ? '&headless=1' : '';
    await this.login().catch(() => {});
    let j = await this.http(`${this.baseUrl}/v1.0/browser_profiles/${encodeURIComponent(id)}/start?automation=1${hq}`, { timeout: 120000 });
    if (j.__status === 401 && this.token) {
      this.loggedIn = false;
      await this.login();
      j = await this.http(`${this.baseUrl}/v1.0/browser_profiles/${encodeURIComponent(id)}/start?automation=1${hq}`, { timeout: 120000 });
    }
    if (!j.success || !j.automation) {
      const eo = j.errorObject || j.error || {};
      const msg = (typeof eo === 'object' ? str(eo.text || eo.message || eo.code) : str(eo)) || JSON.stringify(j).slice(0, 160);
      if (/BAD_REQUEST|subscription|plan|тариф/i.test(msg)) {
        throw new Error('Dolphin не дал запустить профиль. Чаще всего это истёкший тариф Dolphin — тогда и в самом Dolphin кнопки «Запуск» неактивны. (' + msg + ')');
      }
      if (/already|run|duplicate|запущ/i.test(msg)) {
        throw new Error('Профиль уже открыт в Dolphin не через мини-апп. Закрой его на ПК (или кнопкой «Закрыть») и открой снова.');
      }
      throw new Error('Dolphin: ' + msg);
    }
    const { port, wsEndpoint } = j.automation;
    const ws = wsEndpoint ? `ws://127.0.0.1:${port}${wsEndpoint}` : await wsFromPort(port);
    this.wsCache.set(id, ws);
    return ws;
  }

  async stop(id) {
    this.wsCache.delete(id);
    await this.http(`${this.baseUrl}/v1.0/browser_profiles/${encodeURIComponent(id)}/stop`, { timeout: 30000 });
  }
}


/** Найти в JSON первое значение по имени ключа (ответы Dolphin бывают разной формы) */
function findKey(obj, re, ok) {
  if (!obj || typeof obj !== 'object') return null;
  for (const [k, v] of Object.entries(obj)) {
    if (re.test(k) && ok(v)) return v;
  }
  for (const v of Object.values(obj)) {
    const r = findKey(v, re, ok);
    if (r) return r;
  }
  return null;
}

/** Заметка Dolphin: строка или объект {content, color, ...} (content бывает null) */
function notesText(n) {
  const t = n && typeof n === 'object' ? n.content : n;
  return typeof t === 'string' ? t.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() : '';
}

/** Тег Dolphin бывает строкой или объектом {name, color} */
function tagName(t) {
  return str(t && typeof t === 'object' ? t.name || t.title || t.value || '' : t);
}

module.exports = Dolphin;
