const fs = require('fs');
const path = require('path');

/**
 * Токены антидетектов, введённые с телефона. Хранятся ТОЛЬКО на этом ПК: data/credentials.json.
 * Значения из .env используются как начальные (если в файле ничего нет).
 */
const DIR = path.join(__dirname, '..', 'data');
const FILE = path.join(DIR, 'credentials.json');

function load() {
  try {
    return JSON.parse(fs.readFileSync(FILE, 'utf8'));
  } catch (_) {
    return {};
  }
}

function save(obj) {
  fs.mkdirSync(DIR, { recursive: true });
  const tmp = FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, FILE);
}

module.exports = { load, save, FILE };
