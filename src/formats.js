/**
 * Разбор того, что арбитражник вставляет с телефона: прокси одной строкой и куки в любом формате.
 */

const PROXY_TYPES = ['http', 'https', 'socks5', 'socks4'];

/**
 * Прокси одной строкой. Поддерживаются:
 *   socks5://user:pass@host:port   http://host:port
 *   host:port:user:pass            user:pass@host:port
 *   host:port                      host:port@user:pass
 * Возвращает { type, host, port, user, pass } или null (пустая строка / «без прокси»).
 */
function parseProxy(input, defaultType = 'http') {
  let s = String(input || '').trim();
  if (!s || /^(none|no|нет|без прокси|-)$/i.test(s)) return null;
  let type = defaultType;
  const m = s.match(/^([a-z0-9]+):\/\//i);
  if (m) {
    type = m[1].toLowerCase();
    s = s.slice(m[0].length);
  }
  if (type === 'socks') type = 'socks5';
  if (!PROXY_TYPES.includes(type)) throw new Error(`Тип прокси «${type}» не поддерживается (http, https, socks5)`);

  let host, port, user = '', pass = '';
  if (s.includes('@')) {
    const [a, b] = s.split('@');
    const hostFirst = /^[^:]+:\d+$/.test(a) && !/^[^:]+:\d+$/.test(b);
    const [hp, up] = hostFirst ? [a, b] : [b, a];
    [host, port] = hp.split(':');
    const i = up.indexOf(':');
    user = i >= 0 ? up.slice(0, i) : up;
    pass = i >= 0 ? up.slice(i + 1) : '';
  } else {
    const parts = s.split(':');
    if (parts.length < 2) throw new Error('Прокси должен быть в формате host:port или host:port:login:pass');
    [host, port] = parts;
    if (parts.length >= 4) {
      user = parts[2];
      pass = parts.slice(3).join(':');
    } else if (parts.length === 3) {
      user = parts[2];
    }
  }
  port = Number(port);
  if (!host || !Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Не получилось разобрать прокси: проверь хост и порт');
  return { type, host: host.trim(), port, user, pass };
}

const proxyToString = (p) => (p ? `${p.type}://${p.user ? `${p.user}:${p.pass}@` : ''}${p.host}:${p.port}` : '');

/**
 * Куки: JSON-массив (Cookie-Editor / EditThisCookie / экспорт антидетектов), объект {cookies:[...]},
 * base64 от JSON, или Netscape cookies.txt. Возвращает массив в «общем» формате.
 */
function parseCookies(input) {
  let s = String(input || '').trim();
  if (!s) return [];
  // base64 → JSON
  if (!/^[\[{#.]/.test(s) && /^[A-Za-z0-9+/=\s]+$/.test(s) && s.length > 40) {
    try {
      const dec = Buffer.from(s, 'base64').toString('utf8').trim();
      if (/^[\[{]/.test(dec)) s = dec;
    } catch (_) {}
  }
  let list;
  if (/^[\[{]/.test(s)) {
    let j;
    try {
      j = JSON.parse(s);
    } catch (e) {
      throw new Error('Куки похожи на JSON, но он битый: ' + e.message);
    }
    list = Array.isArray(j) ? j : j.cookies || j.data || [];
    if (!Array.isArray(list)) throw new Error('Не нашёл массив куки в JSON');
  } else {
    // Netscape: domain \t flag \t path \t secure \t expiry \t name \t value
    list = [];
    for (const line of s.split(/\r?\n/)) {
      let l = line.trim();
      let httpOnly = false;
      if (l.startsWith('#HttpOnly_')) {
        httpOnly = true;
        l = l.slice('#HttpOnly_'.length);
      } else if (!l || l.startsWith('#')) continue;
      const f = l.split('\t');
      if (f.length < 7) continue;
      list.push({ domain: f[0], path: f[2], secure: /true/i.test(f[3]), expirationDate: Number(f[4]) || undefined, name: f[5], value: f.slice(6).join('\t'), httpOnly });
    }
    if (!list.length) throw new Error('Не понял формат куки. Вставь JSON (Cookie-Editor) или Netscape cookies.txt');
  }
  return list
    .filter((c) => c && c.name !== undefined && (c.domain || c.host || c.url))
    .map((c) => {
      const domain = String(c.domain || c.host || new URL(c.url).hostname);
      const exp = Number(c.expirationDate ?? c.expires ?? c.expiry ?? c.expire ?? 0);
      const ss = String(c.sameSite || c.same_site || '').toLowerCase();
      return {
        name: String(c.name),
        value: String(c.value ?? ''),
        domain,
        path: c.path || '/',
        secure: !!c.secure,
        httpOnly: !!(c.httpOnly ?? c.http_only ?? c.httponly),
        sameSite: ss === 'strict' ? 'Strict' : ss === 'lax' ? 'Lax' : ss === 'none' || ss === 'no_restriction' ? 'None' : undefined,
        expires: exp > 1e12 ? Math.floor(exp / 1000) : exp > 0 ? exp : undefined,
      };
    });
}

/** Куки → параметры CDP Storage.setCookies */
function toCdpCookies(list) {
  return list.map((c) => {
    const o = { name: c.name, value: c.value, domain: c.domain, path: c.path || '/', secure: c.secure || c.sameSite === 'None', httpOnly: c.httpOnly };
    if (c.sameSite) o.sameSite = c.sameSite;
    if (c.expires) o.expires = c.expires;
    return o;
  });
}

/** Куки → формат «экспорт из браузера» (AdsPower/BitBrowser/Undetectable/Octo понимают его) */
function toExportCookies(list) {
  return list.map((c, i) => ({
    domain: c.domain,
    expirationDate: c.expires || undefined,
    hostOnly: !c.domain.startsWith('.'),
    httpOnly: c.httpOnly,
    name: c.name,
    path: c.path,
    sameSite: c.sameSite ? c.sameSite.toLowerCase() : 'unspecified',
    secure: c.secure,
    session: !c.expires,
    value: c.value,
    id: i + 1,
  }));
}

/**
 * Нормализует данные формы профиля.
 * { name, groupId, newGroup, notes, tags[], os, proxy, cookies[], login, password, twofa, startUrl }
 */
function normalizeProfileInput(body, { requireName = true } = {}) {
  const b = body || {};
  const str = (v, max = 2000) => String(v ?? '').trim().slice(0, max);
  const out = {
    name: str(b.name, 100),
    groupId: str(b.groupId, 100),
    newGroup: str(b.newGroup, 100),
    notes: str(b.notes, 5000),
    tags: (Array.isArray(b.tags) ? b.tags : String(b.tags || '').split(/[,\s#]+/)).map((t) => str(t, 50)).filter(Boolean).slice(0, 20),
    os: ['windows', 'mac', 'android'].includes(b.os) ? b.os : 'windows',
    proxyRaw: str(b.proxy, 500),
    login: str(b.login, 200),
    password: str(b.password, 200),
    twofa: str(b.twofa, 200).replace(/\s+/g, ''),
    startUrl: str(b.startUrl, 500),
    keepProxy: !!b.keepProxy,
  };
  if (requireName && !out.name) throw new Error('Укажи название профиля');
  out.proxy = out.proxyRaw ? parseProxy(out.proxyRaw, b.proxyType || 'http') : null;
  out.cookies = b.cookies ? parseCookies(b.cookies) : [];
  return out;
}

/** Данные аккаунта текстом (для антидетектов без отдельных полей логина/пароля) */
function accountNote(i) {
  const lines = [];
  if (i.login) lines.push(`FB login: ${i.login}`);
  if (i.password) lines.push(`FB pass: ${i.password}`);
  if (i.twofa) lines.push(`2FA: ${i.twofa}`);
  return lines.join('\n');
}

module.exports = { parseProxy, proxyToString, parseCookies, toCdpCookies, toExportCookies, normalizeProfileInput, accountNote };
