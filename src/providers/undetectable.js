const { Provider, wsFromPort, str } = require('./base');
const { toExportCookies } = require('../formats');

/** Undetectable — Local API (по умолчанию http://127.0.0.1:25325). Список профилей отдаётся локально. */
class Undetectable extends Provider {
  constructor(o) {
    super({ id: 'undetectable', label: 'Undetectable', color: '#f59e0b', ...o });
    this.raw = {};
  }

  async status() {
    try {
      const j = await this.http(this.baseUrl + '/status', { timeout: 2000, limited: false });
      return j.code === 0 || j.status === 'success' || !!j;
    } catch (_) {
      return this.ping('/list');
    }
  }

  async fetchList() {
    const j = await this.http(this.baseUrl + '/list', { timeout: 20000 });
    if (j.code !== undefined && j.code !== 0) throw new Error('Undetectable: ' + str(j.status || j.message));
    this.raw = j.data || {};
    return this.raw;
  }

  async listProfiles() {
    const data = await this.fetchList();
    return Object.entries(data).map(([id, p]) => ({
      id,
      serial: '',
      name: str(p.name),
      group: str(p.folder),
      remark: str(p.notes),
      ip: '',
      country: '',
      tags: Array.isArray(p.tags) ? p.tags.map(str) : [],
    }));
  }

  get caps() {
    return { create: true, edit: true, delete: true, nativeCookies: true, nativeAccount: true, os: ['windows', 'mac', 'android'], groupsLabel: 'Папка', tags: true };
  }

  async groups() {
    const data = await this.fetchList();
    return [...new Set(Object.values(data).map((p) => str(p.folder)).filter(Boolean))].sort().map((n) => ({ id: n, name: n }));
  }

  body(i, isNew) {
    const b = {};
    if (i.name) b.name = i.name;
    if (isNew) {
      b.os = { windows: 'Windows', mac: 'MacOS', android: 'Android' }[i.os];
      b.browser = 'Chrome';
    }
    if (i.proxyRaw) {
      b.proxy = i.proxy ? `${i.proxy.type}://${i.proxy.host}:${i.proxy.port}${i.proxy.user ? `:${i.proxy.user}:${i.proxy.pass}` : ''}` : 'none';
    } else if (isNew) b.proxy = 'none';
    const folder = i.newGroup || i.groupId;
    if (folder) b.folder = folder;
    b.notes = i.notes;
    b.tags = i.tags;
    if (i.cookies.length) b.cookies = toExportCookies(i.cookies);
    if (i.login || i.password) b.accounts = [{ website: 'facebook.com', username: i.login, password: i.password }];
    if (i.startUrl) b['start-pages'] = i.startUrl;
    return b;
  }

  async call(path, body) {
    const j = await this.http(this.baseUrl + path, body === undefined ? { timeout: 30000 } : { method: 'POST', body, timeout: 60000 });
    if (j.code !== 0 && j.status !== 'success') throw new Error('Undetectable: ' + str(j.status || j.message || JSON.stringify(j).slice(0, 160)));
    return j.data || {};
  }

  async createProfile(i) {
    const d = await this.call('/profile/create', this.body(i, true));
    this.invalidate();
    return str(d.profile_id || d.id);
  }

  async updateProfile(id, i) {
    await this.call(`/profile/update/${encodeURIComponent(id)}`, this.body(i, false));
    this.invalidate();
  }

  async deleteProfile(id) {
    await this.call(`/profile/delete/${encodeURIComponent(id)}`);
    this.invalidate();
  }

  async openSet() {
    try {
      const data = await this.fetchList();
      return new Set(Object.entries(data).filter(([, p]) => p.websocket_link || /start/i.test(str(p.status))).map(([id]) => id));
    } catch (_) {
      return new Set();
    }
  }

  async start(id, { headless = false } = {}) {
    this.lastStartReused = false;
    try {
      const data = await this.fetchList();
      const p = data[id];
      if (p && p.websocket_link) {
        this.lastStartReused = true;
        return p.websocket_link;
      }
    } catch (_) {}
    const flags = headless ? `?chrome_flags=${encodeURIComponent('--headless=new')}` : '';
    const j = await this.http(`${this.baseUrl}/profile/start/${encodeURIComponent(id)}${flags}`, { timeout: 120000 });
    if (j.code !== 0 && j.status !== 'success') throw new Error('Undetectable: ' + str(j.status || j.message || JSON.stringify(j).slice(0, 160)));
    const d = j.data || {};
    if (d.websocket_link) return d.websocket_link;
    if (d.debug_port) return wsFromPort(d.debug_port);
    throw new Error('Undetectable не вернул адрес браузера (профиль должен быть на Chromium)');
  }

  async stop(id) {
    const j = await this.http(`${this.baseUrl}/profile/close/${encodeURIComponent(id)}`, { timeout: 30000 }).catch(() => null);
    if (!j || (j.code !== 0 && j.status !== 'success')) {
      await this.http(`${this.baseUrl}/profile/stop/${encodeURIComponent(id)}`, { timeout: 30000 });
    }
  }
}

module.exports = Undetectable;
