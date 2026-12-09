const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

/**
 * Хранилище hub: один JSON-файл (для тысяч пользователей хватает с запасом).
 * Пишется атомарно и не чаще раза в 300 мс.
 */
const DIR = path.join(__dirname, '..', '..', 'data');
const FILE = process.env.HUB_DB || path.join(DIR, 'hub.json');

const DEFAULT_PLANS = [
  { id: 'free', name: 'Тест', maxProfiles: 20, periodDays: 30, priceStars: 0, priceUsd: 0, public: false, note: 'Выдаётся по бесплатному инвайту' },
  { id: 'basic', name: 'Basic', maxProfiles: 100, periodDays: 30, priceStars: 500, priceUsd: 10, public: true, note: '' },
  { id: 'pro', name: 'Pro', maxProfiles: 0, periodDays: 30, priceStars: 1500, priceUsd: 30, public: true, note: 'Без лимита профилей' },
];

const DEFAULT_SETTINGS = { freeSlots: 1000, registrationOpen: true, adminContact: '' };

let data = null;
let timer = null;

function load() {
  if (data) return data;
  try {
    data = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  } catch (_) {
    data = {};
  }
  data.users = data.users || {};
  data.invites = data.invites || {};
  data.plans = data.plans && data.plans.length ? data.plans : DEFAULT_PLANS.map((p) => ({ ...p }));
  data.settings = { ...DEFAULT_SETTINGS, ...(data.settings || {}) };
  data.pairCodes = data.pairCodes || {};
  data.log = data.log || [];
  return data;
}

function save() {
  clearTimeout(timer);
  timer = setTimeout(flush, 300);
}

function flush() {
  clearTimeout(timer);
  if (!data) return;
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  const tmp = FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 1), { mode: 0o600 });
  fs.renameSync(tmp, FILE);
}
process.on('exit', flush);
process.on('SIGINT', () => {
  flush();
  process.exit(0);
});

const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const rnd = (n = 32) => crypto.randomBytes(n).toString('hex');

/** Код без похожих символов: 8 символов вида K7QX-M2PA */
function humanCode(len = 8) {
  const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let s = '';
  for (let i = 0; i < len; i++) s += abc[crypto.randomInt(abc.length)];
  return s.slice(0, 4) + '-' + s.slice(4);
}

function audit(actor, action, details) {
  const d = load();
  d.log.unshift({ at: new Date().toISOString(), actor, action, details });
  if (d.log.length > 2000) d.log.length = 2000;
  save();
}

module.exports = { load, save, flush, sha, rnd, humanCode, audit, FILE };
