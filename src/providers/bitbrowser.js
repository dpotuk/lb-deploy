const { Provider, wsFromPort, str } = require('./base');
const { toExportCookies } = require('../formats');

/** BitBrowser — Local API (по умолчанию http://127.0.0.1:54345), все запросы POST. */
class BitBrowser extends Provider {
  constructor(o) {
    super({ id: 'bitbrowser', label: 'BitBrowser', color: '#ef4444', ...o });
  }

  get auth() {
    return {
      mode: 'optional',
      label: 'API-ключ BitBrowser (если включён)',
      help: 'BitBrowser → Local API. Если ключ не включён — просто нажми «Войти».',
    };
  }

  headers() {
    return this.token ? { 'x-api-key': this.token } : {};
  }

  async post(path, body = {}, timeout = 30000) {
    const j = await this.http(this.baseUrl + path, { method: 'POST', body, headers: this.headers(), timeout });
    if (j.success === false) throw new Error('BitBrowser: ' + str(j.msg || j.message));
    return j.data;
  }

  async status() {
    try {
      await this.http(this.baseUrl + '/health', { method: 'POST', body: {}, headers: this.headers(), timeout: 2000, limited: false });
      return true;
    } catch (_) {
      return false;
    }
  }

  async listProfiles() {
    const all = [];
    for (let page = 0; page < 50; page++) {
      const d = await this.post('/browser/list', { page, pageSize: 100 });
      const list = (d && d.list) || [];
      all.push(...list);
      if (list.length < 100) break;
    }
    return all.map((p) => ({
      id: str(p.id),
      serial: str(p.seq),
      name: str(p.name),
      group: str(p.groupName || p.groupId),
      remark: str(p.remark),
      ip: str(p.lastIp || p.host),
      country: str(p.lastCountry),
      tags: [],
    }));
  }

  get caps() {
    return { create: true, edit: true, delete: true, nativeCookies: true, nativeAccount: true, os: ['windows', 'mac', 'android'], groupsLabel: 'Группа', tags: false };
  }

  async groups() {
    const d = await this.post('/group/list', { page: 0, pageSize: 200 });
    return ((d && d.list) || []).map((g) => ({ id: str(g.id), name: str(g.groupName) }));
  }

  async groupFor(i) {
    if (!i.newGroup) return i.groupId || undefined;
    const ex = (await this.groups()).find((g) => g.name === i.newGroup);
    if (ex) return ex.id;
    const d = await this.post('/group/add', { groupName: i.newGroup, sortNum: 0 });
    return str(d && d.id);
  }

  fields(i) {
    const f = {};
    if (i.name) f.name = i.name;
    f.remark = i.notes;
    if (i.proxyRaw || !i.proxy) {
      if (i.proxy) Object.assign(f, { proxyMethod: 2, proxyType: i.proxy.type, host: i.proxy.host, port: String(i.proxy.port), proxyUserName: i.proxy.user, proxyPassword: i.proxy.pass });
      else if (i.proxyRaw) Object.assign(f, { proxyMethod: 2, proxyType: 'noproxy' });
    }
    if (i.login) f.userName = i.login;
    if (i.password) f.password = i.password;
    if (i.twofa) f.faSecretKey = i.twofa;
    if (i.cookies.length) f.cookie = JSON.stringify(toExportCookies(i.cookies));
    if (i.startUrl) f.url = i.startUrl;
    return f;
  }

  async createProfile(i) {
    const ostype = { windows: 'PC', mac: 'PC', android: 'Android' }[i.os];
    const os = { windows: 'Win32', mac: 'MacIntel', android: 'Linux armv8l' }[i.os];
    const body = {
      platform: 'https://www.facebook.com',
      proxyMethod: 2,
      proxyType: 'noproxy',
      ...this.fields(i),
      groupId: await this.groupFor(i),
      browserFingerPrint: { coreVersion: '', ostype, os },
    };
    const d = await this.post('/browser/update', body, 60000);
    this.invalidate();
    return str(d && d.id);
  }

  async updateProfile(id, i) {
    const f = this.fields(i);
    const g = await this.groupFor(i);
    if (g) f.groupId = g;
    await this.post('/browser/update/partial', { ids: [id], ...f }, 60000);
    this.invalidate();
  }

  async deleteProfile(id) {
    await this.post('/browser/delete', { id });
    this.invalidate();
  }

  async openSet() {
    try {
      const d = await this.post('/browser/pids/all', {}, 5000);
      return new Set(Object.keys(d || {}));
    } catch (_) {
      return super.openSet();
    }
  }

  async start(id, { headless = false } = {}) {
    this.lastStartReused = this.wsCache.has(id);
    const d = await this.post('/browser/open', headless ? { id, args: ['--headless=new'] } : { id }, 120000);
    let ws = d && d.ws;
    if (!ws && d && d.http) ws = await wsFromPort(String(d.http).split(':').pop());
    if (!ws) throw new Error('BitBrowser не вернул адрес браузера');
    this.wsCache.set(id, ws);
    return ws;
  }

  async stop(id) {
    this.wsCache.delete(id);
    await this.post('/browser/close', { id });
  }
}

module.exports = BitBrowser;
