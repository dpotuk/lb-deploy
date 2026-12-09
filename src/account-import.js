/**
 * Распознавание аккаунтов из файлов продавцов и экспортов антидетектов.
 * Форматы у всех разные, поэтому поля определяем по содержимому, а не по номеру колонки.
 * На вход — текст (txt/csv) или JSON; на выход — массив аккаунтов в общем виде.
 */
const { parseProxy, parseCookies } = require('./formats');
const { xlsxRows, docxText } = require('./unzip');

// Заголовки колонок → наши поля. Ключи сравниваем в нижнем регистре.
const HEADER_MAP = [
  ['name', ['имя акка', 'имя профиля', 'название', 'name', 'имя']],
  ['fbLogin', ['login fb', 'логин fb', 'fb login', 'логин', 'login', 'uid', 'id fb']],
  ['fbPassword', ['пароль fb', 'password fb', 'pass fb', 'пароль', 'password', 'pass']],
  ['email', ['почта login', 'почта логин', 'почта', 'email', 'e-mail', 'mail']],
  ['emailPassword', ['почта пароль', 'пароль почты', 'email pass', 'mail pass']],
  ['twofa', ['код 2fa', '2fa secret', '2fa key', 'ключ 2fa', 'секрет 2fa', '2fa-ключ']],
  ['token', ['token', 'токен', 'access token']],
  ['userAgent', ['user agent', 'useragent', 'ua', 'юзер агент']],
  ['cookies', ['cookies json', 'cookies', 'cookie', 'куки']],
  ['proxy', ['proxy', 'прокси']],
  ['notes', ['заметка', 'notes', 'note', 'лимит']],
];
function headerField(h) {
  const t = String(h || '').trim().toLowerCase();
  for (const [field, syn] of HEADER_MAP) if (syn.includes(t)) return field;
  return null;
}

const RE = {
  token: /^EAA[A-Za-z0-9]{30,}$/,                 // FB Graph access token (EAAB…)
  ua: /Mozilla\/\d.+(AppleWebKit|Gecko)/i,
  email: /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/,
  fbId: /^\d{14,17}$/,                            // c_user
  base32: /^[A-Z2-7]{16}(?:[A-Z2-7]{2,48})?$/,    // 2FA-секрет (после удаления пробелов)
};

// Похоже ли поле на JSON-массив куки
function looksCookieJson(s) {
  const t = s.trim();
  if (!/^[\[{]/.test(t)) return false;
  return /"?c_user"?|facebook\.com|"name"\s*:/.test(t);
}

function classifyField(raw) {
  const s = String(raw).trim();
  if (!s) return { type: 'empty' };
  if (looksCookieJson(s)) return { type: 'cookies', value: s };
  if (RE.ua.test(s)) return { type: 'ua', value: s };
  if (RE.token.test(s)) return { type: 'token', value: s };
  if (RE.email.test(s)) return { type: 'email', value: s };
  if (RE.fbId.test(s)) return { type: 'fbid', value: s };
  const nospace = s.replace(/\s+/g, '').toUpperCase();
  if (RE.base32.test(nospace) && /[A-Z]/.test(nospace)) return { type: 'twofa', value: nospace };
  // прокси: host:port[:user:pass] или схема://…
  if (/:/.test(s) && !/\s/.test(s)) {
    try { const p = parseProxy(s); if (p) return { type: 'proxy', value: s, proxy: p }; } catch (_) {}
  }
  // чисто числовой индекс строки (1..9999) — мусор
  if (/^\d{1,4}$/.test(s)) return { type: 'index', value: s };
  // короткая строка с буквами — пароль
  if (/[A-Za-z]/.test(s) && s.length >= 4 && s.length <= 64 && !/\s/.test(s)) return { type: 'password', value: s };
  return { type: 'other', value: s };
}

function splitRow(line) {
  if (line.includes('\t')) return line.split('\t');
  // колоночные форматы без табов: разделитель ; , или | (но не внутри JSON)
  if (/[;|]/.test(line) && !/^\s*[\[{]/.test(line)) return line.split(/[;|]/);
  return [line];
}

// Строка превращается в аккаунт, если в ней есть куки ИЛИ email/ID + ещё одно поле
function rowToAccount(fields) {
  const parts = fields.map(classifyField);
  const has = (t) => parts.some((p) => p.type === t);
  if (!has('cookies') && !((has('email') || has('fbid')) && parts.filter((p) => p.value).length >= 2)) return null;

  const emails = parts.filter((p) => p.type === 'email').map((p) => p.value);
  const pwds = parts.filter((p) => p.type === 'password').map((p) => p.value);
  const cookiesRaw = (parts.find((p) => p.type === 'cookies') || {}).value || '';
  let cookies = [];
  try { cookies = cookiesRaw ? parseCookies(cookiesRaw) : []; } catch (_) {}
  const cUser = (cookies.find((c) => c.name === 'c_user') || {}).value;
  const fbId = cUser || (parts.find((p) => p.type === 'fbid') || {}).value || '';
  const ua = (parts.find((p) => p.type === 'ua') || {}).value || '';
  const platform = /Android|iPhone|Mobile/i.test(ua) ? 'android' : /Mac OS X|Macintosh/i.test(ua) ? 'mac' : 'windows';

  return {
    fbId,
    fbPassword: pwds[0] || '',
    email: emails[0] || '',
    emailPassword: pwds[1] || '',
    recoveryEmail: emails[1] || '',
    twofa: (parts.find((p) => p.type === 'twofa') || {}).value || '',
    token: (parts.find((p) => p.type === 'token') || {}).value || '',
    userAgent: ua,
    platform,
    proxy: (parts.find((p) => p.type === 'proxy') || {}).proxy || null,
    cookies,
    cookieCount: cookies.length,
    fbCookieCount: cookies.filter((c) => /facebook/i.test(c.domain)).length,
  };
}

// Таблица с заголовками (xlsx/csv). rows[0] — заголовок.
function parseTable(rows) {
  if (!rows || rows.length < 2) return [];
  const header = rows[0].map(headerField);
  if (!header.some(Boolean)) return null; // не наша таблица — пусть решает построчный разбор
  const out = [];
  for (let r = 1; r < rows.length; r++) {
    const row = rows[r];
    if (!row.some((c) => String(c).trim())) continue;
    const f = {};
    header.forEach((field, i) => { if (field && row[i] != null && String(row[i]).trim()) f[field] = String(row[i]).trim(); });
    if (!Object.keys(f).length) continue;
    let cookies = [];
    try { cookies = f.cookies ? parseCookies(f.cookies) : []; } catch (_) {}
    const cUser = (cookies.find((c) => c.name === 'c_user') || {}).value;
    const loginIsEmail = f.fbLogin && RE.email.test(f.fbLogin);
    const loginIsId = f.fbLogin && RE.fbId.test(f.fbLogin);
    // 2FA: берём только если это base32-секрет, а не список резервных кодов
    const twofaClean = (f.twofa || '').replace(/\s+/g, '').toUpperCase();
    const ua = f.userAgent || '';
    out.push({
      name: f.name || '',
      fbId: cUser || (loginIsId ? f.fbLogin : '') || '',
      fbLogin: loginIsEmail || loginIsId ? '' : f.fbLogin || '',
      fbPassword: f.fbPassword || '',
      email: f.email || (loginIsEmail ? f.fbLogin : '') || '',
      emailPassword: f.emailPassword || '',
      recoveryEmail: '',
      twofa: RE.base32.test(twofaClean) && /[A-Z]/.test(twofaClean) ? twofaClean : '',
      token: f.token && RE.token.test(f.token) ? f.token : '',
      userAgent: ua,
      platform: /Android|iPhone|Mobile/i.test(ua) ? 'android' : /Mac OS X|Macintosh/i.test(ua) ? 'mac' : 'windows',
      proxy: (() => { try { return f.proxy ? parseProxy(f.proxy) : null; } catch (_) { return null; } })(),
      cookies,
      cookieCount: cookies.length,
      fbCookieCount: cookies.filter((c) => /facebook/i.test(c.domain)).length,
    });
  }
  return out;
}

/** Разбор по имени файла: xlsx, docx, json, txt/csv. buf — Buffer, name — имя файла. */
function parseFile(buf, name = '') {
  const ext = String(name).toLowerCase().match(/\.(\w+)$/);
  const e = ext ? ext[1] : '';
  if (e === 'xlsx' || e === 'xlsm') { const t = parseTable(xlsxRows(buf)); if (t && t.length) return t; return []; }
  if (e === 'docx') return parseAccounts(docxText(buf), { kind: 'text' });
  const text = buf.toString('utf8');
  if (e === 'csv') {
    const rows = text.split(/\r?\n/).filter((l) => l.trim()).map((l) => l.split(/[,;\t]/));
    const t = parseTable(rows); if (t) return t;
  }
  return parseAccounts(text, { kind: e === 'json' ? 'json' : 'text' });
}

/** Основной разбор. kind: 'json'|'text' (xlsx/docx конвертируются в text заранее). */
function parseAccounts(content, { kind = 'text' } = {}) {
  const text = String(content || '');
  // целый файл — JSON (экспорт куки одного аккаунта или массив аккаунтов)
  const trimmed = text.trim();
  if (kind === 'json' || /^[\[{]/.test(trimmed)) {
    try {
      const j = JSON.parse(trimmed);
      const arr = Array.isArray(j) ? j : j.accounts || j.profiles || null;
      // массив куки → один аккаунт
      if (Array.isArray(j) && j.length && j[0] && j[0].name !== undefined && j[0].domain !== undefined) {
        const acc = rowToAccount([trimmed]);
        return acc ? [acc] : [];
      }
      if (Array.isArray(arr) && arr[0] && !arr[0].name) {
        return arr.map((o) => rowToAccount([JSON.stringify(o.cookies || o.cookie || []), o.login || o.email || '', o.password || '', o.fbId || o.uid || '', o.twofa || o.fakey || '', o.proxy || ''])).filter(Boolean);
      }
    } catch (_) {}
  }
  // построчно
  const out = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const acc = rowToAccount(splitRow(line));
    if (acc) out.push(acc);
  }
  return out;
}

module.exports = { parseAccounts, parseFile, parseTable, classifyField, rowToAccount };
