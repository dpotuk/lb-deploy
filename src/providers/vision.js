const { Provider, wsFromPort, str } = require('./base');
const { accountNote } = require('../formats');

/**
 * Vision Browser
 *  - Local API (http://127.0.0.1:3030): /start/{folder}/{profile}, /stop/{folder}/{profile}, /list
 *  - Cloud API (https://api.browser.vision/api/v1, заголовок X-Token): папки, профили, прокси
 * ID профиля внутри мини-аппа: "folderId/profileId".
 */
class Vision extends Provider {
  constructor(o) {
    super({ id: 'vision', label: 'Vision', color: '#ec4899', ...o });
    this.cloud = process.env.VISION_CLOUD_URL || 'https://api.browser.vision/api/v1';
  }

  headers() {
    return this.token ? { 'X-Token': this.token } : {};
  }

  get auth() {
    return {
      mode: 'required',
      label: 'API-токен Vision (X-Token)',
      help: 'Vision → Настройки → API → скопируй токен и вставь сюда.',
    };
  }

  async verify() {
    if (!this.token) throw new Error('Вставь токен');
    await super.verify();
  }

  async status() {
    return this.ping('/list');
  }

  async listProfiles() {
    if (!this.token) return [];
    const fj = await this.http(`${this.cloud}/folders`, { headers: this.headers() });
    if (fj.__status === 401 || !Array.isArray(fj.data)) throw new Error('Vision: токен не подошёл');
    const folders = arr(fj.data);
    const all = [];
    for (const f of folders) {
      const folderId = str(f.id);
      const folderName = str(f.folder_name || f.name);
      for (let pn = 0; pn < 50; pn++) {
        const pj = await this.http(`${this.cloud}/folders/${folderId}/profiles?ps=100&pn=${pn}`, { headers: this.headers() });
        const items = arr(pj.data && (pj.data.items || pj.data.profiles || pj.data));
        for (const p of items) {
          all.push({
            id: `${folderId}/${str(p.id)}`,
            serial: '',
            name: str(p.profile_name || p.name),
            group: folderName,
            remark: str(p.profile_notes || p.notes),
            ip: '',
            country: '',
            tags: arr(p.profile_tags || p.tags).map((t) => str(t.name || t)),
          });
        }
        if (items.length < 100) break;
      }
    }
    return all;
  }

  get caps() {
    return { create: true, edit: true, delete: true, nativeCookies: false, nativeAccount: false, os: ['windows', 'mac', 'android'], groupsLabel: 'Папка', tags: false, groupRequired: true };
  }

  async cloudCall(method, path, body) {
    const j = await this.http(this.cloud + path, { method, body, headers: this.headers(), timeout: 30000 });
    if (j.__status >= 400) throw new Error('Vision: ' + str(j.message || j.error || 'HTTP ' + j.__status).slice(0, 200));
    return j;
  }

  async groups() {
    const j = await this.cloudCall('GET', '/folders');
    return arr(j.data).map((f) => ({ id: str(f.id), name: str(f.folder_name || f.name) }));
  }

  async folderFor(i) {
    if (i.newGroup) {
      const ex = (await this.groups()).find((g) => g.name === i.newGroup);
      if (ex) return ex.id;
      const j = await this.cloudCall('POST', '/folders', { folder_name: i.newGroup, folder_icon: 'Google', folder_color: '#2f6bff' });
      return str((j.data && j.data.id) || j.id);
    }
    if (i.groupId) return i.groupId;
    const first = (await this.groups())[0];
    if (!first) throw new Error('Vision: создай хотя бы одну папку');
    return first.id;
  }

  /** Прокси в Vision — отдельная сущность папки: создаём и берём её id */
  async proxyId(folderId, i) {
    if (!i.proxy) return null;
    const p = i.proxy;
    const j = await this.cloudCall('POST', `/folders/${folderId}/proxies`, {
      proxies: [{ proxy_name: `${p.host}:${p.port}`, proxy_type: p.type.toUpperCase() === 'SOCKS4' ? 'SOCKS5' : p.type.toUpperCase(), proxy_ip: p.host, proxy_port: p.port, proxy_username: p.user, proxy_password: p.pass }],
    });
    const d = Array.isArray(j.data) ? j.data[0] : j.data;
    return str(d && d.id) || null;
  }

  async createProfile(i) {
    const folderId = await this.folderFor(i);
    const plat = { windows: 'windows', mac: 'macos', android: 'android' }[i.os];
    const fpj = await this.cloudCall('GET', `/fingerprints/${plat}/latest`);
    const fp = fpj.data || fpj;
    const body = {
      profile_name: i.name,
      profile_notes: [i.notes, accountNote(i)].filter(Boolean).join('\n'),
      profile_tags: [],
      new_profile_tags: i.tags,
      proxy_id: await this.proxyId(folderId, i),
      profile_status: null,
      platform: { windows: 'Windows', mac: 'macOS', android: 'Android' }[i.os],
      browser: 'Chrome',
      fingerprint: { ...fp, webrtc_pref: 'auto', canvas_pref: 'real', webgl_pref: 'real', ports_protection: [3389, 5900, 5800, 7070, 6568, 5938] },
    };
    const j = await this.cloudCall('POST', `/folders/${folderId}/profiles`, body);
    this.invalidate();
    return `${folderId}/${str(j.data && j.data.id)}`;
  }

  async updateProfile(id, i) {
    const [folderId, profileId] = id.split('/');
    const body = { profile_notes: [i.notes, accountNote(i)].filter(Boolean).join('\n') };
    if (i.name) body.profile_name = i.name;
    if (i.proxyRaw) body.proxy_id = await this.proxyId(folderId, i);
    await this.cloudCall('PATCH', `/folders/${folderId}/profiles/${profileId}`, body);
    this.invalidate();
  }

  async deleteProfile(id) {
    const [folderId, profileId] = id.split('/');
    await this.cloudCall('DELETE', `/folders/${folderId}/profiles/${profileId}`);
    this.invalidate();
  }

  async running() {
    const j = await this.http(this.baseUrl + '/list', { headers: this.headers(), timeout: 5000, limited: false });
    return arr(j.profiles);
  }

  async openSet() {
    try {
      return new Set((await this.running()).map((p) => `${p.folder_id}/${p.profile_id}`));
    } catch (_) {
      return new Set();
    }
  }

  async start(id, { headless = false } = {}) {
    this.lastStartReused = false;
    const [folderId, profileId] = id.split('/');
    try {
      const r = (await this.running()).find((p) => p.profile_id === profileId);
      if (r && r.port) {
        this.lastStartReused = true;
        return wsFromPort(r.port, { tries: 4 });
      }
    } catch (_) {}
    const j = headless
      ? await this.http(`${this.baseUrl}/start/${folderId}/${profileId}`, { method: 'POST', body: { args: ['--headless'] }, headers: this.headers(), timeout: 120000 })
      : await this.http(`${this.baseUrl}/start/${folderId}/${profileId}`, { headers: this.headers(), timeout: 120000 });
    if (!j.port) throw new Error('Vision: ' + str(j.message || j.error || JSON.stringify(j).slice(0, 160)));
    return wsFromPort(j.port);
  }

  async stop(id) {
    const [folderId, profileId] = id.split('/');
    await this.http(`${this.baseUrl}/stop/${folderId}/${profileId}`, { headers: this.headers(), raw: true, timeout: 30000 });
  }
}

const arr = (v) => (Array.isArray(v) ? v : []);
module.exports = Vision;
