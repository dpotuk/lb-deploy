const crypto = require('crypto');

/**
 * Проверка подписи Telegram WebApp initData.
 * https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app
 */
function validateInitData(initData, botToken, maxAgeSec = 24 * 3600) {
  if (!initData || typeof initData !== 'string') return { ok: false, error: 'no initData' };
  const params = new URLSearchParams(initData);
  const hash = params.get('hash');
  if (!hash) return { ok: false, error: 'no hash' };
  params.delete('hash');

  const dataCheckString = [...params.entries()]
    .map(([k, v]) => `${k}=${v}`)
    .sort()
    .join('\n');

  const secret = crypto.createHmac('sha256', 'WebAppData').update(botToken).digest();
  const computed = crypto.createHmac('sha256', secret).update(dataCheckString).digest('hex');

  const a = Buffer.from(computed, 'hex');
  const b = Buffer.from(hash, 'hex');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { ok: false, error: 'bad signature' };
  }

  const authDate = Number(params.get('auth_date') || 0);
  if (!authDate || Date.now() / 1000 - authDate > maxAgeSec) {
    return { ok: false, error: 'initData expired' };
  }

  let user = null;
  try {
    user = JSON.parse(params.get('user') || 'null');
  } catch (_) {}
  if (!user || !user.id) return { ok: false, error: 'no user' };
  return { ok: true, user };
}

/** Простое хранилище сессий в памяти: token -> { userId, exp } */
class Sessions {
  constructor(ttlMs = 12 * 3600 * 1000) {
    this.ttl = ttlMs;
    this.map = new Map();
  }
  create(userId) {
    const token = crypto.randomBytes(32).toString('hex');
    this.map.set(token, { userId, exp: Date.now() + this.ttl });
    return token;
  }
  check(token) {
    if (!token) return null;
    const s = this.map.get(token);
    if (!s) return null;
    if (s.exp < Date.now()) {
      this.map.delete(token);
      return null;
    }
    return s;
  }
}

module.exports = { validateInitData, Sessions };
