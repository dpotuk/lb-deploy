const { Provider, wsFromPort, str } = require('./base');
const { toExportCookies, accountNote } = require('../formats');

/**
 * Octo Browser
 *  - Local API (http://127.0.0.1:58888): start/stop/active
 *  - Cloud API (https://app.octobrowser.net, заголовок X-Octo-Api-Token): список профилей
 */
class Octo extends Provider {
  constructor(o) {
    super({ id: 'octo', label: 'Octo Browser', color: '#8b5cf6', ...o });
    this.cloud = process.env.OCTO_CLOUD_URL || 'https://app.octobrowser.net/api/v2/automation';
    this.active = new Map(); // uuid -> ws
  }

  get auth() {
    return {
      mode: 'required',
      label: 'API-токен Octo Browser',
      help: 'Octo Browser → Настройки → Дополнительно → API-токен (доступен владельцу/мастер-аккаунту). Без токена видны только уже открытые профили.',
    };
  }

  async verify() {
    if (!this.token) throw new Error('Вставь токен');
    await super.verify();
  }

  async status() {
    return this.ping('/api/profiles/active');
  }

  async fetchActive() {
    const j = await this.http(this.baseUrl + '/api/profiles/active', { timeout: 5000, limited: false });
    const list = Array.isArray(j) ? j : j.data || [];
    this.active = new Map(list.map((p) => [str(p.uuid), p.ws_endpoint || '']));
    return list;
  }

  async listProfiles() {
    if (!this.token) {
      const act = await this.fetchActive().catch(() => []);
      return act.map((p) => ({ id: str(p.uuid), serial: '', name: str(p.title || p.uuid), group: '', remark: '', ip: '', country: '', tags: [] }));
    }
    const all = [];
    for (let page = 0; page < 50; page++) {
      const j = await this.http(`${this.cloud}/profiles?page_len=100&page=${page}&fields=title,description,tags,proxy`, {
        headers: { 'X-Octo-Api-Token': this.token },
      });
      if (j.__status === 401 || j.__status === 403 || j.success === false || !Array.isArray(j.data)) throw new Error('Octo: токен не подошёл');
      const list = j.data || [];
      all.push(...list);
      if (list.length < 100) break;
    }
    return all.map((p) => ({
      id: str(p.uuid),
      serial: '',
      name: str(p.title),
      group: '',
      remark: str(p.description),
      ip: str(p.proxy && p.proxy.host),
      country: '',
      tags: Array.isArray(p.tags) ? p.tags.map(str) : [],
    }));
  }

  get caps() {
    return { create: true, edit: true, delete: true, nativeCookies: true, nativeAccount: false, os: ['windows', 'mac', 'android'], groupsLabel: '', tags: true };
  }

  async cloudCall(method, path, body) {
    const j = await this.http(this.cloud + path, { method, body, headers: { 'X-Octo-Api-Token': this.token }, timeout: 30000 });
    if (j.__status >= 400 || j.success === false) {
      throw new Error('Octo: ' + str(j.error || j.msg || j.detail || (j.errors && JSON.stringify(j.errors)) || 'HTTP ' + j.__status).slice(0, 200));
    }
    return j;
  }

  proxyBody(i) {
    if (!i.proxy) return null;
    const type = i.proxy.type === 'socks4' ? 'socks5' : i.proxy.type;
    return { type, host: i.proxy.host, port: i.proxy.port, login: i.proxy.user, password: i.proxy.pass };
  }

  async createProfile(i) {
    const body = {
      title: i.name,
      description: [i.notes, accountNote(i)].filter(Boolean).join('\n'),
      tags: i.tags,
      fingerprint: { os: { windows: 'win', mac: 'mac', android: 'android' }[i.os] },
    };
    const proxy = this.proxyBody(i);
    if (proxy) body.proxy = proxy;
    if (i.cookies.length) body.cookies = toExportCookies(i.cookies);
    if (i.startUrl) body.start_pages = [i.startUrl];
    const j = await this.cloudCall('POST', '/profiles', body);
    this.invalidate();
    return str((j.data && j.data.uuid) || j.uuid);
  }

  async updateProfile(id, i) {
    const body = { description: [i.notes, accountNote(i)].filter(Boolean).join('\n'), tags: i.tags };
    if (i.name) body.title = i.name;
    if (i.proxyRaw) body.proxy = this.proxyBody(i);
    if (i.cookies.length) body.cookies = toExportCookies(i.cookies);
    if (i.startUrl) body.start_pages = [i.startUrl];
    await this.cloudCall('PATCH', `/profiles/${encodeURIComponent(id)}`, body);
    this.invalidate();
  }

  async deleteProfile(id) {
    await this.cloudCall('DELETE', '/profiles', { uuids: [id], skip_trash_bin: false });
    this.invalidate();
  }

  async openSet() {
    try {
      await this.fetchActive();
      return new Set(this.active.keys());
    } catch (_) {
      return new Set();
    }
  }

  async start(id, { headless = false } = {}) {
    this.lastStartReused = false;
    try {
      await this.fetchActive();
      const ws = this.active.get(id);
      if (ws) {
        this.lastStartReused = true;
        return ws;
      }
      if (this.active.has(id)) {
        throw new Error('Профиль уже открыт в Octo без порта отладки. Закрой его на ПК (или кнопкой «Закрыть») и открой снова.');
      }
    } catch (e) {
      if (/уже открыт/.test(e.message)) throw e;
    }
    const j = await this.http(this.baseUrl + '/api/profiles/start', {
      method: 'POST',
      body: { uuid: id, headless: !!headless, debug_port: true, timeout: 120, only_local: true },
      timeout: 150000,
    });
    if (j.ws_endpoint) return j.ws_endpoint;
    if (j.debug_port) return wsFromPort(j.debug_port);
    throw new Error('Octo: ' + str(j.error || j.msg || j.detail || JSON.stringify(j).slice(0, 160)));
  }

  async stop(id) {
    await this.http(this.baseUrl + '/api/profiles/stop', { method: 'POST', body: { uuid: id }, timeout: 30000 });
  }
}

module.exports = Octo;
