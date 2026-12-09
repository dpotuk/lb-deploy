const AdsPower = require('./adspower');
const Dolphin = require('./dolphin');
const Octo = require('./octo');
const Undetectable = require('./undetectable');
const Vision = require('./vision');
const BitBrowser = require('./bitbrowser');

const env = (k, d = '') => (process.env[k] || d).trim();

const DEFS = {
  adspower: () => new AdsPower({ baseUrl: env('ADSPOWER_URL', 'http://127.0.0.1:50325'), token: env('ADSPOWER_API_KEY'), exePath: env('ADSPOWER_EXE') }),
  dolphin: () => new Dolphin({ baseUrl: env('DOLPHIN_URL', 'http://127.0.0.1:3001'), token: env('DOLPHIN_TOKEN'), exePath: env('DOLPHIN_EXE') }),
  octo: () => new Octo({ baseUrl: env('OCTO_URL', 'http://127.0.0.1:58888'), token: env('OCTO_TOKEN'), exePath: env('OCTO_EXE') }),
  undetectable: () => new Undetectable({ baseUrl: env('UNDETECTABLE_URL', 'http://127.0.0.1:25325'), exePath: env('UNDETECTABLE_EXE') }),
  vision: () => new Vision({ baseUrl: env('VISION_URL', 'http://127.0.0.1:3030'), token: env('VISION_TOKEN'), exePath: env('VISION_EXE') }),
  bitbrowser: () => new BitBrowser({ baseUrl: env('BITBROWSER_URL', 'http://127.0.0.1:54345'), token: env('BITBROWSER_API_KEY'), exePath: env('BITBROWSER_EXE') }),
};

/** Какие браузеры включены: BROWSERS=adspower,dolphin,... (по умолчанию — все) */
function createProviders() {
  const wanted = env('BROWSERS', Object.keys(DEFS).join(','))
    .toLowerCase()
    .split(',')
    .map((s) => s.trim())
    .filter((s) => DEFS[s]);
  const map = new Map();
  for (const id of wanted) map.set(id, DEFS[id]());
  return map;
}

module.exports = { createProviders };
