const { Provider, str } = require('./base');
const { toExportCookies } = require('../formats');

/** AdsPower — Local API v1 (по умолчанию http://127.0.0.1:50325). Лимит ~1 запрос/сек. */
class AdsPower extends Provider {
  constructor(o) {
    super({ id: 'adspower', label: 'AdsPower', color: '#2f6bff', minInterval: 1100, ...o });
  }

  get auth() {
    return {
      mode: 'optional',
      label: 'API-ключ AdsPower (если включена проверка ключа)',
      help: 'AdsPower → Настройки → Local API → API Key. Если проверка ключа выключена — просто нажми «Войти» с пустым полем.',
    };
  }

  get caps() {
    return { create: true, edit: true, delete: true, nativeCookies: true, nativeAccount: true, os: ['windows', 'mac', 'android'], groupsLabel: 'Группа', tags: false };
  }

  async call(path, opts = {}) {
    const headers = this.token ? { Authorization: `Bearer ${this.token}` } : {};
    if (opts.body !== undefined) opts = { method: 'POST', ...opts };
    const j = await this.http(this.baseUrl + path, { headers, ...opts });
    if (j.code !== 0) throw new Error(`AdsPower: ${j.msg || 'ошибка ' + j.code}`);
    return j.data || {};
  }

  async status() {
    try {
      const j = await this.http(this.baseUrl + '/status', { timeout: 2000, limited: false });
      return j.code === 0;
    } catch (_) {
      return false;
    }
  }

  async listProfiles() {
    const all = [];
    for (let page = 1; page <= 50; page++) {
      const d = await this.call(`/api/v1/user/list?page=${page}&page_size=100`);
      const list = d.list || [];
      all.push(...list);
      if (list.length < 100) break;
    }
    return all.map((p) => ({
      id: str(p.user_id),
      serial: str(p.serial_number),
      name: str(p.name),
      group: str(p.group_name),
      remark: str(p.remark),
      ip: str(p.ip || p.last_ip),
      country: str(p.ip_country),
      tags: [],
    }));
  }

  async groups() {
    const d = await this.call('/api/v1/group/list?page=1&page_size=2000');
    return (d.list || []).map((g) => ({ id: str(g.group_id), name: str(g.group_name) }));
  }

  async groupFor(i) {
    if (i.newGroup) {
      const ex = (await this.groups()).find((g) => g.name === i.newGroup);
      if (ex) return ex.id;
      const d = await this.call('/api/v1/group/create', { body: { group_name: i.newGroup } });
      return str(d.group_id);
    }
    return i.groupId || '0';
  }

  proxyConfig(i) {
    if (!i.proxy) return { proxy_soft: 'no_proxy' };
    return {
      proxy_soft: 'other',
      proxy_type: i.proxy.type === 'socks4' ? 'socks5' : i.proxy.type,
      proxy_host: i.proxy.host,
      proxy_port: String(i.proxy.port),
      proxy_user: i.proxy.user,
      proxy_password: i.proxy.pass,
    };
  }

  async createProfile(i) {
    const sys = { windows: 'Windows', mac: 'Mac OS X', android: 'Android' }[i.os];
    const body = {
      name: i.name,
      group_id: await this.groupFor(i),
      domain_name: 'facebook.com',
      remark: i.notes,
      user_proxy_config: this.proxyConfig(i),
      fingerprint_config: { automatic_timezone: '1', random_ua: { ua_system_version: [sys] } },
    };
    if (i.startUrl) body.open_urls = [i.startUrl];
    if (i.login) body.username = i.login;
    if (i.password) body.password = i.password;
    if (i.twofa) body.fakey = i.twofa;
    if (i.cookies.length) body.cookie = JSON.stringify(toExportCookies(i.cookies));
    if (!body.username && !body.cookie) body.repeat_config = ['0'];
    const d = await this.call('/api/v1/user/create', { body });
    this.invalidate();
    return str(d.id);
  }

  async updateProfile(id, i) {
    const body = { user_id: id };
    if (i.name) body.name = i.name;
    body.remark = i.notes;
    if (i.groupId || i.newGroup) body.group_id = await this.groupFor(i);
    if (i.proxyRaw) body.user_proxy_config = this.proxyConfig(i);
    if (i.login) body.username = i.login;
    if (i.password) body.password = i.password;
    if (i.twofa) body.fakey = i.twofa;
    if (i.cookies.length) body.cookie = JSON.stringify(toExportCookies(i.cookies));
    if (i.startUrl) body.open_urls = [i.startUrl];
    await this.call('/api/v1/user/update', { body });
    this.invalidate();
  }

  async deleteProfile(id) {
    await this.call('/api/v1/user/delete', { body: { user_ids: [id] } });
    this.invalidate();
  }

  async openSet() {
    try {
      const d = await this.call('/api/v1/browser/local-active');
      return new Set((d.list || []).map((x) => str(x.user_id)));
    } catch (_) {
      return new Set();
    }
  }

  async start(id, { headless = false } = {}) {
    this.lastStartReused = false;
    try {
      const d = await this.call(`/api/v1/browser/active?user_id=${encodeURIComponent(id)}`);
      if (d.status === 'Active' && d.ws && d.ws.puppeteer) {
        this.lastStartReused = true;
        return d.ws.puppeteer;
      }
    } catch (_) {}
    const d = await this.call(`/api/v1/browser/start?user_id=${encodeURIComponent(id)}${headless ? '&headless=1' : ''}`, { timeout: 120000 });
    if (!d.ws || !d.ws.puppeteer) throw new Error('AdsPower не вернул адрес браузера');
    return d.ws.puppeteer;
  }

  async stop(id) {
    await this.call(`/api/v1/browser/stop?user_id=${encodeURIComponent(id)}`);
  }
}

module.exports = AdsPower;
