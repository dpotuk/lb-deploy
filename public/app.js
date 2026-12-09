(() => {
  'use strict';
  const tg = window.Telegram && window.Telegram.WebApp;
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  let token = null;
  let profiles = [];
  let group = '';
  const busy = new Set();

  // ---- оформление: тема, акцент, шрифт и размер текста (хранятся на сервере и в телефоне) ----
  let me = null;
  const tgUser = (tg && tg.initDataUnsafe && tg.initDataUnsafe.user) || null;
  const ls = (k, v) => { try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch (_) {} return null; };
  // палитра акцентов: id + превью-цвет для кружка (светлый/тёмный хэндлятся в CSS)
  const ACCENTS = [
    { id: 'indigo', c: '#4338f5' }, { id: 'violet', c: '#7c3aed' }, { id: 'blue', c: '#2563eb' },
    { id: 'teal', c: '#0d9488' }, { id: 'green', c: '#0a8f54' }, { id: 'rose', c: '#e11d48' }, { id: 'amber', c: '#d9730b' },
  ];
  const FONTS = ['onest', 'inter', 'manrope', 'system'];
  const accentOk = (v) => ACCENTS.some((a) => a.id === v);
  const settings = {
    theme: ls('lb-theme') || 'auto',
    accent: accentOk(ls('lb-accent')) ? ls('lb-accent') : 'indigo',
    font: FONTS.includes(ls('lb-font')) ? ls('lb-font') : 'onest',
    fontSize: ls('lb-fs') || 'normal',
    hiddenProfiles: ls('lb-hidden') === '1',
  };
  function applyTheme() {
    const dark = settings.theme === 'dark' || (settings.theme === 'auto' && !!(tg && tg.colorScheme === 'dark'));
    document.documentElement.classList.toggle('dark', dark);
    try {
      tg && tg.setHeaderColor && tg.setHeaderColor(dark ? '#1a1b33' : '#ffffff');
      tg && tg.setBackgroundColor && tg.setBackgroundColor(dark ? '#0f1022' : '#f2f3f8');
    } catch (_) {}
  }
  function applyAccent() {
    document.documentElement.setAttribute('data-accent', settings.accent);
  }
  function applyFontFamily() {
    const c = document.documentElement.classList;
    c.remove('font-inter', 'font-manrope', 'font-system');
    if (settings.font && settings.font !== 'onest') c.add('font-' + settings.font);
  }
  function applyFont() {
    const c = document.documentElement.classList;
    c.remove('fs-small', 'fs-large');
    if (settings.fontSize === 'small') c.add('fs-small');
    if (settings.fontSize === 'large') c.add('fs-large');
  }
  applyTheme();
  applyAccent();
  applyFontFamily();
  applyFont();
  if (tg) {
    try { tg.onEvent('themeChanged', applyTheme); } catch (_) {}
    tg.ready();
    tg.expand();
    try { tg.disableVerticalSwipes && tg.disableVerticalSwipes(); } catch (_) {}
  }

  // ================= общие =================
  let toastTimer;
  function toast(text, ms = 2500) {
    const t = $('toast');
    t.textContent = text;
    t.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.add('hidden'), ms);
  }
  function haptic(kind = 'light') {
    try { tg && tg.HapticFeedback.impactOccurred(kind); } catch (_) {}
  }
  async function api(path, opts = {}) {
    const res = await fetch(path, {
      method: opts.method || 'GET',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: opts.body ? JSON.stringify(opts.body) : undefined,
    });
    const json = await res.json().catch(() => ({}));
    if (res.status === 401 && path !== '/api/auth' && !opts.retried) { await auth(); return api(path, { ...opts, retried: true }); }
    if (res.status === 402 && ['expired', 'banned', 'no_plan'].includes(json.code)) { refreshMe().then(() => showPaywall(json.code)); }
    if (!res.ok) throw Object.assign(new Error(json.error || 'Ошибка ' + res.status), { status: res.status, code: json.code });
    return json;
  }
  const inviteFromUrl = new URLSearchParams(location.search).get('invite') || (tg && tg.initDataUnsafe && tg.initDataUnsafe.start_param) || '';
  async function auth(invite) {
    const initData = tg && tg.initData;
    if (!initData) throw new Error('Открой LazyBuyer через Telegram-бота');
    const res = await fetch('/api/auth', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ initData, invite: invite || undefined }) });
    const json = await res.json().catch(() => ({}));
    if (json.needInvite) throw Object.assign(new Error('need invite'), { needInvite: true, info: json });
    if (!res.ok) throw Object.assign(new Error(json.error || 'Нет доступа'), { code: json.code });
    token = json.token;
    setMe(json.me);
  }
  function setMe(m) {
    me = m;
    if (me.name) $('hello').textContent = `Привет, ${me.name.split(' ')[0]}. Проверим рекламу?`;
    const st = me.settings || {};
    if (st.theme && st.theme !== settings.theme) { settings.theme = st.theme; ls('lb-theme', st.theme); applyTheme(); }
    if (st.accent && accentOk(st.accent) && st.accent !== settings.accent) { settings.accent = st.accent; ls('lb-accent', st.accent); applyAccent(); }
    if (st.font && FONTS.includes(st.font) && st.font !== settings.font) { settings.font = st.font; ls('lb-font', st.font); applyFontFamily(); }
    if (st.fontSize && st.fontSize !== settings.fontSize) { settings.fontSize = st.fontSize; ls('lb-fs', st.fontSize); applyFont(); }
    if (typeof st.hiddenProfiles === 'boolean') { settings.hiddenProfiles = st.hiddenProfiles; ls('lb-hidden', st.hiddenProfiles ? '1' : '0'); }
  }
  async function refreshMe() {
    setMe(await api('/api/me'));
    return me;
  }

  function openSheet(title, html) {
    $('sheet-title').textContent = title;
    $('sheet-body').innerHTML = html;
    $('sheet').classList.remove('hidden');
    $('sheet-bg').classList.remove('hidden');
  }
  function closeSheet() {
    $('sheet').classList.add('hidden');
    $('sheet-bg').classList.add('hidden');
  }
  $('sheet-close').onclick = closeSheet;
  $('sheet-bg').onclick = closeSheet;

  // ================= список профилей =================
  let browsers = []; // [{id,label,color,online,canLaunch,hint}]
  let errors = {};
  let browserFilter = ''; // выбранный антидетект
  let listLimit = null;
  let screen = 'home';
  const keyOf = (p) => p.browser + '|' + p.id;
  const bInfo = (id) => browsers.find((b) => b.id === id) || { label: id, color: '#888' };

  async function loadProfiles(force) {
    $('refresh').disabled = true;
    try {
      const r = await api(`/api/profiles?browser=${encodeURIComponent(browserFilter)}${force ? '&force=1' : ''}`);
      browsers = r.browsers;
      errors = r.errors || {};
      profiles = r.profiles;
      listLimit = r.limit || null;
      const cur = bInfo(browserFilter);
      const pill = $('ads-status');
      pill.textContent = cur.online ? 'на связи' : 'офлайн';
      pill.className = 'pill ' + (cur.online ? 'on' : 'off');
      if (cur.online && cur.signedIn === false && screen === 'list') return showLogin(browserFilter);
      renderNotes();
      renderGroups();
      renderProfiles();
    } catch (e) {
      $('ads-status').textContent = 'нет связи';
      $('ads-status').className = 'pill off';
      $('list-empty').textContent = e.message;
      $('list-empty').classList.remove('hidden');
    } finally {
      $('refresh').disabled = false;
    }
  }

  function renderBrowsers() {
    const shown = browsers.filter((b) => b.online || b.canLaunch);
    const box = $('browsers');
    if (shown.length <= 1 && !browserFilter) { box.innerHTML = ''; box.classList.add('hidden'); return; }
    box.classList.remove('hidden');
    const all = `<button class="bchip ${browserFilter === '' ? 'active' : ''}" data-b="">Все браузеры</button>`;
    box.innerHTML = all + shown
      .map((b) => {
        const n = profiles.filter((p) => p.browser === b.id).length;
        return `<button class="bchip ${browserFilter === b.id ? 'active' : ''} ${b.online ? '' : 'off'}" data-b="${b.id}" style="--c:${b.color}">
          <i></i>${esc(b.label)}${b.online ? ` <span>${n}</span>` : ' <span>офлайн</span>'}</button>`;
      })
      .join('');
  }
  $('browsers').onclick = (e) => {
    const b = e.target.closest('.bchip');
    if (!b) return;
    haptic();
    browserFilter = b.dataset.b;
    localStorage.setItem('bf', browserFilter);
    group = '';
    renderBrowsers(); renderNotes(); renderGroups(); renderProfiles();
  };

  // подсказки: браузер офлайн (с кнопкой запуска), нужен токен, ошибка API
  function renderNotes() {
    const list = browsers.filter((b) => !browserFilter || b.id === browserFilter);
    const notes = [];
    for (const b of list) {
      if (b.online && !b.signedIn) continue;
      if (!b.online && (browserFilter || b.canLaunch)) {
        notes.push(`<div class="banner"><span><b>${esc(b.label)}</b> не запущен</span>${b.canLaunch ? `<button class="btn small" data-launch="${b.id}">Запустить</button>` : ''}</div>`);
      } else if (b.online && errors[b.id]) {
        const e = errors[b.id];
        if (/api.?key|token|токен|401|unauthor/i.test(e)) {
          const what = b.id === 'adspower' ? 'В AdsPower включена «Проверка API» — нужен API-ключ. Сгенерируй его в AdsPower → API & MCP и введи здесь.' : `${b.label} не принял токен — войди заново.`;
          notes.push(`<div class="banner"><span>${esc(what)}</span><button class="btn small primary" data-relogin="${b.id}">${b.id === 'adspower' ? 'Ввести API-ключ' : 'Войти'}</button></div>`);
        } else if (/paid|платн|subscri|подписк|plan/i.test(e)) {
          notes.push(`<div class="banner"><span>${esc(b.label)}: Local API доступен только на платном тарифе. Продли подписку в ${esc(b.label)}.<br><small>${esc(e)}</small></span></div>`);
        } else {
          notes.push(`<div class="banner"><span>${esc(e)}</span></div>`);
        }
      } else if (b.online && b.hint) {
        notes.push(`<div class="banner info"><span>${esc(b.hint)}</span></div>`);
      }
    }
    if (listLimit && listLimit.max && listLimit.used > listLimit.max) {
      notes.push(`<div class="banner info"><span>По тарифу доступно ${listLimit.max} из ${listLimit.used} профилей. Остальные под замком.</span><button class="btn small primary" data-upgrade="1">Тарифы</button></div>`);
    }
    $('notes').innerHTML = notes.join('');
  }
  $('notes').onclick = async (e) => {
    if (e.target.closest('[data-upgrade]')) return showPaywall('limit');
    const rl = e.target.closest('[data-relogin]');
    if (rl) return showLogin(rl.dataset.relogin);
    const b = e.target.closest('[data-launch]');
    if (!b) return;
    try {
      await api(`/api/b/${b.dataset.launch}/launch`, { method: 'POST' });
      toast(`Запускаю ${bInfo(b.dataset.launch).label}… подожди ~20 сек`);
      setTimeout(() => loadProfiles(true), 20000);
    } catch (err) { toast(err.message, 4000); }
  };

  const inBrowser = () => profiles.filter((p) => !browserFilter || p.browser === browserFilter);

  function renderGroups() {
    const base = inBrowser();
    const names = [...new Set(base.map((p) => p.group).filter(Boolean))].sort();
    const tagNames = [...new Set(base.flatMap((p) => p.tags || []).filter(Boolean))].sort();
    const openCount = base.filter((p) => p.open).length;
    const chips = [['', `Все ${base.length}`], ['__open', `Открытые ${openCount}`], ...names.map((n) => [n, n]), ...tagNames.map((t) => ['#' + t, '#' + t])];
    $('groups').innerHTML = chips
      .map(([v, label]) => `<button class="chip ${v === group ? 'active' : ''}" data-g="${esc(v)}">${esc(label)}</button>`)
      .join('');
  }
  $('groups').onclick = (e) => {
    const b = e.target.closest('.chip');
    if (!b) return;
    group = b.dataset.g;
    renderGroups();
    renderProfiles();
  };

  function renderProfiles() {
    const q = $('search').value.trim().toLowerCase();
    const multi = !browserFilter && new Set(profiles.map((p) => p.browser)).size > 1;
    const list = inBrowser().filter((p) => {
      if (group === '__open' && !p.open) return false;
      if (group.startsWith('#') && !(p.tags || []).includes(group.slice(1))) return false;
      if (group && group !== '__open' && !group.startsWith('#') && p.group !== group) return false;
      if (!q) return true;
      return [p.serial, p.name, p.group, p.remark, p.ip, p.id, ...(p.tags || [])].some((v) => String(v || '').toLowerCase().includes(q));
    });
    list.sort((a, b) => (b.open - a.open) || a.browser.localeCompare(b.browser) || (Number(a.serial) - Number(b.serial)) || a.name.localeCompare(b.name));
    $('profiles').innerHTML = list
      .map((p, idx) => {
        const k = keyOf(p);
        const b = busy.has(k);
        const tags = [
          p.group && `<span class="tag grp">${esc(p.group)}</span>`,
          ...(p.tags || []).map((t) => `<span class="tag">#${esc(t)}</span>`),
          p.ip && `<span class="tag ip">${esc(p.ip)}${p.country ? ' ' + esc(p.country.toUpperCase()) : ''}</span>`,
          p.remark && `<span class="tag note">${esc(p.remark.split('\n')[0])}</span>`,
        ].filter(Boolean).join('');
        if (p.locked) {
          return `<div class="card locked" data-key="${esc(k)}">
          <div class="num">${esc(p.serial || idx + 1)}<i></i></div>
          <div class="info"><div class="name">${esc(p.name || p.id)}</div>${tags ? `<div class="meta">${tags}</div>` : ''}</div>
          <div class="actions"><button class="lock" data-act="locked" aria-label="Недоступно на тарифе"><svg><use href="#i-lock"/></svg></button></div></div>`;
        }
        return `<div class="card ${p.open ? 'open' : ''}" data-key="${esc(k)}">
          <div class="num">${esc(p.serial || idx + 1)}<i></i></div>
          <div class="info">
            <div class="name">${esc(p.name || p.id)}</div>
            ${tags ? `<div class="meta">${tags}</div>` : ''}
          </div>
          <div class="actions">
            <button class="btn small ${p.open ? '' : 'primary'}" data-act="view" ${b ? 'disabled' : ''}>${b ? '…' : p.open ? 'Смотреть' : 'Открыть'}</button>
            <button class="icon-btn" data-act="more" aria-label="Действия"><svg><use href="#i-more"/></svg></button>
          </div>
        </div>`;
      })
      .join('');
    const empty = $('list-empty');
    const caps = bInfo(browserFilter).caps || {};
    $('fab').classList.toggle('hidden', !caps.create || !!errors[browserFilter]);
    $('import-btn').classList.toggle('hidden', !caps.create || !!errors[browserFilter]);
    if (!list.length && errors[browserFilter]) {
      empty.classList.add('hidden');
    } else if (!list.length) {
      empty.innerHTML = profiles.length
        ? '<b>Ничего не найдено</b>Попробуй другой запрос или сбрось фильтр.'
        : `<b>Профилей пока нет</b>${caps.create ? 'Создай первый — с прокси, куки и аккаунтом.<br><button class="btn primary" data-act="create">Создать профиль</button>' : ''}`;
      empty.classList.remove('hidden');
    } else empty.classList.add('hidden');
  }

  $('list-empty').onclick = (e) => { if (e.target.closest('[data-act="create"]')) openForm(null); };
  $('fab').onclick = () => { haptic(); openForm(null); };
  $('import-btn').onclick = () => { haptic(); openImport(); };

  // ================= импорт аккаунтов =================
  let importAccts = [];
  let importFile = null; // {name, base64}
  function openImport() {
    importAccts = []; importFile = null;
    $('imp-text').value = ''; $('imp-url').value = ''; $('imp-proxy').value = '';
    $('imp-filename').textContent = '';
    $('imp-result').classList.add('hidden');
    show('import');
  }
  const readAsBase64 = (file) => new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(String(r.result).split(',')[1] || '');
    r.onerror = rej;
    r.readAsDataURL(file);
  });
  $('imp-file').onchange = async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    importFile = { name: f.name, base64: await readAsBase64(f) };
    $('imp-filename').textContent = `Файл: ${f.name}`;
  };
  $('imp-paste').onclick = async () => {
    try { $('imp-text').value = await navigator.clipboard.readText(); } catch (_) { toast('Нажми на поле и вставь вручную', 3000); $('imp-text').focus(); }
  };
  $('imp-scan').onclick = async () => {
    const body = {};
    if (importFile) { body.fileBase64 = importFile.base64; body.fileName = importFile.name; }
    else if ($('imp-url').value.trim()) body.url = $('imp-url').value.trim();
    else if ($('imp-text').value.trim()) body.text = $('imp-text').value.trim();
    else return toast('Вставь текст, прикрепи файл или дай ссылку', 2800);
    const btn = $('imp-scan'); btn.disabled = true; btn.textContent = 'Распознаю…';
    try {
      const r = await api('/api/import', { method: 'POST', body });
      importAccts = r.accounts || [];
      renderImport();
      if (!importAccts.length) toast('Не нашёл аккаунтов в этом файле', 3500);
    } catch (err) { toast(err.message, 4500); }
    btn.disabled = false; btn.textContent = 'Распознать';
  };
  function impTag(ok, text) { return `<span class="imp-tag ${ok ? 'ok' : 'no'}">${text}</span>`; }
  function renderImport() {
    const b = bInfo(browserFilter);
    $('imp-count').textContent = `· ${importAccts.length} · в ${esc(b.label)}`;
    $('imp-result').classList.toggle('hidden', !importAccts.length);
    $('imp-list').innerHTML = importAccts.map((a, i) => {
      const title = a.name || a.email || a.fbId || `Аккаунт ${i + 1}`;
      const tags = [
        impTag(a.fbCookieCount > 0, a.fbCookieCount ? `куки ${a.fbCookieCount}` : 'нет куки'),
        a.email ? impTag(true, 'почта') : '',
        a.fbPassword ? impTag(true, 'пароль') : '',
        a.twofa ? impTag(true, '2FA') : '',
        a.token ? impTag(true, 'токен') : '',
        impTag(!!a.proxy, a.proxy ? 'прокси' : 'без прокси'),
        impTag(true, a.platform),
      ].join('');
      return `<label class="imp-row"><input type="checkbox" class="imp-ck" data-i="${i}" checked />
        <div class="grow"><div class="t">${esc(title)}</div><div class="imp-tags">${tags}</div></div></label>`;
    }).join('');
  }
  $('imp-create').onclick = async () => {
    const b = bInfo(browserFilter);
    const picks = [...document.querySelectorAll('.imp-ck:checked')].map((c) => importAccts[+c.dataset.i]);
    if (!picks.length) return toast('Отметь хотя бы один аккаунт', 2500);
    const sharedProxy = $('imp-proxy').value.trim();
    const btn = $('imp-create'); btn.disabled = true;
    let ok = 0, fail = 0;
    for (let i = 0; i < picks.length; i++) {
      const a = picks[i];
      btn.textContent = `Создаю ${i + 1}/${picks.length}…`;
      const proxyStr = a.proxy ? `${a.proxy.type}://${a.proxy.user ? `${a.proxy.user}:${a.proxy.pass}@` : ''}${a.proxy.host}:${a.proxy.port}` : sharedProxy;
      const notes = [a.email && `Почта: ${a.email}`, a.emailPassword && `Пароль почты: ${a.emailPassword}`, a.recoveryEmail && `Резерв: ${a.recoveryEmail}`, a.token && 'Token сохранён'].filter(Boolean).join('\n');
      const body = {
        name: a.name || (a.email ? a.email.split('@')[0] : '') || a.fbId || `Импорт ${i + 1}`,
        os: a.platform, tags: 'import',
        login: a.fbLogin || a.email || a.fbId || '',
        password: a.fbPassword || '',
        twofa: a.twofa || '',
        cookies: a.cookies && a.cookies.length ? JSON.stringify(a.cookies) : '',
        proxy: proxyStr || '', notes,
        startUrl: DEFAULT_START,
      };
      try { await api(`/api/b/${b.id}/profiles`, { method: 'POST', body }); ok++; }
      catch (err) { fail++; if (err.code === 'limit') { toast(err.message, 5000); break; } }
    }
    btn.disabled = false; btn.textContent = 'Создать профили';
    try { tg && tg.HapticFeedback.notificationOccurred(fail ? 'warning' : 'success'); } catch (_) {}
    toast(`Создано ${ok}${fail ? `, не вышло ${fail}` : ''}`, 4000);
    if (ok) { show('list'); loadProfiles(true); }
  };

  $('profiles').onclick = async (e) => {
    const btn = e.target.closest('button[data-act]');
    if (!btn) return;
    const k = btn.closest('.card').dataset.key;
    const p = profiles.find((x) => keyOf(x) === k);
    haptic();
    if (btn.dataset.act === 'locked') { toast('Профиль за пределами тарифа', 2500); return showPaywall('limit'); }
    if (btn.dataset.act === 'view') openViewer(p);
    else if (btn.dataset.act === 'more') profileMenu(p);
  };

  async function stopProfile(p) {
    const k = keyOf(p);
    busy.add(k); renderProfiles();
    try {
      await api(`/api/b/${p.browser}/profiles/${encodeURIComponent(p.id)}/stop`, { method: 'POST' });
      p.open = false;
      toast('Профиль закрыт');
    } catch (err) { toast(err.message, 4000); }
    busy.delete(k); renderGroups(); renderProfiles();
  }

  // ---------- меню профиля ----------
  let menuProfile = null;
  function profileMenu(p) {
    menuProfile = p;
    const caps = bInfo(p.browser).caps || {};
    const row = (act, title, sub = '', cls = '') => `<button class="row ${cls}" data-pm="${act}"><div class="grow"><div class="t">${title}</div>${sub ? `<div class="u">${sub}</div>` : ''}</div></button>`;
    openSheet(p.name || p.id, `
      <div class="group-list">
        ${row('open', p.open ? 'Смотреть' : 'Открыть', p.open ? 'Профиль уже запущен на ПК' : 'Запустить и показать экран')}
        ${caps.edit ? row('edit', 'Редактировать', 'Название, заметка, прокси, аккаунт') : ''}
        ${row('cookies', 'Импортировать куки', 'JSON или cookies.txt — профиль запустится')}
        ${p.open ? row('stop', 'Закрыть на ПК') : ''}
      </div>
      ${caps.delete ? `<div class="group-list">${row('delete', 'Удалить профиль', '', 'danger')}</div>` : ''}`);
  }

  function cookiesSheet(p) {
    menuProfile = p;
    openSheet('Импорт куки', `
      <p class="help" style="margin-top:0">Вставь куки аккаунта. Профиль «${esc(p.name || p.id)}» запустится, и куки сохранятся в нём.</p>
      <textarea id="ck-text" class="input mono" rows="6" placeholder="JSON из Cookie-Editor или cookies.txt"></textarea>
      <div class="qrow">
        <button class="btn ghost" data-pm="ck-paste">Вставить</button>
        <label class="btn ghost">Из файла<input type="file" id="ck-file" accept=".json,.txt,application/json,text/plain" hidden /></label>
      </div>
      <button class="btn primary big" data-pm="ck-save">Загрузить куки</button>`);
    $('ck-file').onchange = async (e) => { const f = e.target.files[0]; if (f) $('ck-text').value = await f.text(); };
  }

  function confirmAsync(text) {
    return new Promise((resolve) => {
      if (tg && tg.showConfirm) tg.showConfirm(text, resolve);
      else resolve(confirm(text));
    });
  }

  $('search').oninput = renderProfiles;
  $('refresh').onclick = () => { haptic(); loadProfiles(true); };

  // ================= навигация =================
  const VIEWS = { boot: 'boot-view', invite: 'invite-view', pair: 'pair-view', settings: 'settings-view', paywall: 'paywall-view', home: 'home-view', login: 'login-view', list: 'list-view', form: 'form-view', import: 'import-view', viewer: 'viewer-view' };
  function show(name) {
    screen = name;
    for (const [k, id] of Object.entries(VIEWS)) $(id).classList.toggle('hidden', k !== name);
    const root = ['home', 'boot', 'invite'].includes(name) || (name === 'paywall' && me && !me.access.active) || (name === 'pair' && me && !me.agent.paired);
    if (tg) root ? tg.BackButton.hide() : tg.BackButton.show();
    document.querySelectorAll(`#${VIEWS[name]} .back-btn`).forEach((b) => b.classList.toggle('hidden', root));
    if (name !== 'pair') stopPairPolling();
    closeSheet();
  }
  function goBack() {
    if (!$('sheet').classList.contains('hidden')) return closeSheet();
    if (screen === 'viewer') return closeViewer();
    if (screen === 'form') return show('list');
    if (screen === 'import') return show('list');
    if (screen === 'settings') return showHome();
    if (screen === 'pair') return me && me.agent.paired ? showSettings() : null;
    if (screen === 'paywall') return me && me.access.active ? showHome() : null;
    if (screen === 'login' || screen === 'list') return showHome();
  }
  if (tg) tg.BackButton.onClick(goBack);
  document.querySelectorAll('.back-btn').forEach((b) => (b.onclick = () => { haptic(); goBack(); }));

  const initials = (label) => label.replace(/[^A-Za-zА-Яа-я ]/g, '').split(' ').map((w) => w[0]).join('').slice(0, 2).toUpperCase();

  // ---------- экран 1: выбор антидетекта ----------
  async function showHome() {
    show('home');
    await loadHome();
  }
  async function loadHome() {
    try {
      const r = await api('/api/status');
      browsers = r.browsers;
      renderHome();
    } catch (e) {
      $('home-summary').innerHTML = '';
      if (e.code === 'agent_offline') {
        $('home-list').innerHTML = `<div class="empty"><b>ПК не в сети</b>Запусти на компьютере LazyBuyer Agent — профили появятся здесь сами.<br><button class="btn primary" id="home-pair">Как подключить ПК</button></div>`;
        $('home-pair').onclick = () => showPair();
      } else $('home-list').innerHTML = `<div class="empty">${esc(e.message)}</div>`;
    }
  }
  function renderHome() {
    const card = (b) => {
      let st, cls = '';
      if (!b.online) st = b.canLaunch ? 'Не запущен. Нажми, чтобы запустить' : 'Не запущен на ПК';
      else if (!b.signedIn) { st = 'Нужно войти'; cls = 'warn'; }
      else { st = 'На связи'; cls = 'ok'; }
      return `<button class="bcard ${b.online ? '' : 'off'}" data-b="${b.id}" style="--c:${b.color}">
        <div class="bl">${esc(initials(b.label))}</div>
        <div class="grow"><div class="t">${esc(b.label)}</div><div class="s ${cls}">${esc(st)}</div></div>
        <div class="go"><svg><use href="#i-fwd"/></svg></div></button>`;
    };
    const on = browsers.filter((b) => b.online);
    const off = browsers.filter((b) => !b.online);
    const ready = on.filter((b) => b.signedIn).length;
    $('home-summary').innerHTML = `
      <div class="stat"><b>${on.length}<span style="font-size:.95rem;color:var(--muted);font-weight:500"> из ${browsers.length}</span></b><span>антидетектов запущено</span></div>
      <div class="stat"><b>${ready}</b><span>готовы к работе</span></div>`;
    $('home-list').innerHTML =
      (on.length
        ? `<h2 class="sec-title">Запущены на ПК</h2><div class="group-list">${on.map(card).join('')}</div>`
        : `<div class="banner"><span>Ни один антидетект на ПК не отвечает. Запусти нужный и проверь, что у него включён Local API.</span></div>`) +
      (off.length ? `<h2 class="sec-title">Не запущены</h2><div class="group-list">${off.map(card).join('')}</div>` : '');
  }
  $('home-list').onclick = async (e) => {
    const c = e.target.closest('.bcard');
    if (!c) return;
    haptic();
    const b = bInfo(c.dataset.b);
    if (!b.online) {
      if (!b.canLaunch) return toast(`Запусти ${b.label} на ПК (или укажи путь к нему в .env, чтобы запускать отсюда)`, 4000);
      try {
        await api(`/api/b/${b.id}/launch`, { method: 'POST' });
        toast(`Запускаю ${b.label}… подожди ~20 сек`, 4000);
        setTimeout(loadHome, 20000);
      } catch (err) { toast(err.message, 4000); }
      return;
    }
    if (!b.signedIn) return showLogin(b.id);
    showList(b.id);
  };
  $('home-refresh').onclick = () => { haptic(); loadHome(); };

  // ---------- экран 2: вход ----------
  function showLogin(id) {
    const b = bInfo(id);
    browserFilter = id;
    $('login-title').textContent = 'Вход в ' + b.label;
    $('login-logo').textContent = initials(b.label);
    $('login-logo').style.setProperty('--c', b.color);
    $('login-label').textContent = (b.auth && b.auth.label) || 'API-токен';
    $('login-help').textContent = (b.auth && b.auth.help) || '';
    $('login-token').value = '';
    $('login-token').type = 'password';
    $('login-token').placeholder = b.auth && b.auth.mode === 'optional' ? 'Можно оставить пустым' : 'Вставь токен';
    $('login-submit').disabled = false;
    $('login-submit').textContent = 'Войти';
    show('login');
  }
  $('login-eye').onclick = () => { const i = $('login-token'); i.type = i.type === 'password' ? 'text' : 'password'; };
  $('login-paste').onclick = async () => {
    try {
      const t = await navigator.clipboard.readText();
      if (t) $('login-token').value = t.trim();
    } catch (_) {
      toast('Нажми на поле и вставь вручную (долгое нажатие → Вставить)', 3500);
      $('login-token').focus();
    }
  };
  $('login-form').onsubmit = async (e) => {
    e.preventDefault();
    const b = bInfo(browserFilter);
    const token = $('login-token').value.trim();
    if (!token && b.auth && b.auth.mode === 'required') return toast('Вставь токен', 2500);
    $('login-submit').disabled = true;
    $('login-submit').textContent = 'Проверяю…';
    try {
      await api(`/api/b/${b.id}/login`, { method: 'POST', body: { token } });
      try { tg && tg.HapticFeedback.notificationOccurred('success'); } catch (_) {}
      $('login-token').value = '';
      b.signedIn = true;
      showList(b.id);
    } catch (err) {
      try { tg && tg.HapticFeedback.notificationOccurred('error'); } catch (_) {}
      toast(err.message, 4500);
      $('login-submit').disabled = false;
      $('login-submit').textContent = 'Войти';
    }
  };

  // ---------- экран 3: профили ----------
  function showList(id) {
    if (browserFilter !== id) { profiles = []; group = ''; $('search').value = ''; $('profiles').innerHTML = ''; }
    browserFilter = id;
    $('list-title').textContent = bInfo(id).label;
    $('logout').classList.toggle('hidden', !(bInfo(id).auth && bInfo(id).auth.mode !== 'none'));
    show('list');
    loadProfiles(false);
  }
  $('logout').onclick = async () => {
    const b = bInfo(browserFilter);
    if (!(await confirmAsync(`Выйти из ${b.label}? Токен будет удалён с ПК, профили в самом ${b.label} не трогаются.`))) return;
    try {
      await api(`/api/b/${b.id}/logout`, { method: 'POST' });
      toast('Вы вышли');
      showHome();
    } catch (err) { toast(err.message, 4000); }
  };

  // ================= форма профиля =================
  const DEFAULT_START = 'https://adsmanager.facebook.com/adsmanager/manage/campaigns';
  let editing = null; // профиль, который редактируем (null — создаём новый)
  let formOs = 'windows';
  let formPt = 'http';
  const pf = () => $('pform').elements;

  function setSeg(segId, attr, value) {
    $(segId).querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset[attr] === value));
  }
  $('os-seg').onclick = (e) => { const b = e.target.closest('button'); if (b) { formOs = b.dataset.os; setSeg('os-seg', 'os', formOs); } };
  $('ptype-seg').onclick = (e) => { const b = e.target.closest('button'); if (b) { formPt = b.dataset.pt; setSeg('ptype-seg', 'pt', formPt); } };

  async function openForm(p) {
    editing = p;
    const b = bInfo(browserFilter);
    const caps = b.caps || {};
    $('pform').reset();
    formOs = 'windows'; setSeg('os-seg', 'os', formOs);
    formPt = 'http'; setSeg('ptype-seg', 'pt', formPt);
    $('form-title').textContent = p ? 'Редактировать' : `Новый профиль`;
    $('pform-submit').textContent = p ? 'Сохранить изменения' : 'Создать профиль';
    $('pform-submit').disabled = false;
    // какие поля показывать в этом антидетекте
    $('f-os').classList.toggle('hidden', !!p || (caps.os || []).length < 2);
    $('os-seg').querySelectorAll('button').forEach((x) => x.classList.toggle('hidden', !(caps.os || []).includes(x.dataset.os)));
    $('f-tags').classList.toggle('hidden', !caps.tags);
    $('f-group').classList.toggle('hidden', !caps.groupsLabel);
    $('f-newgroup').classList.add('hidden');
    $('f-group-label').textContent = caps.groupsLabel || 'Группа';
    $('acc-hint').textContent = caps.nativeAccount ? '' : `В ${b.label} нет отдельных полей для аккаунта — логин, пароль и 2FA сохранятся в заметке профиля.`;
    $('cookies-hint').textContent = caps.nativeCookies ? '' : 'Куки загрузятся через браузер: после сохранения профиль запустится на ПК.';
    $('proxy-input').placeholder = p ? 'Пусто — оставить как есть' : 'host:port:login:pass';
    $('proxy-hint').textContent = p
      ? 'Оставь пустым, чтобы не менять. Чтобы убрать прокси, напиши «без прокси».'
      : 'Подойдёт любой формат: host:port:login:pass, login:pass@host:port или socks5://… Тип из строки важнее переключателя.';
    $('starturl-input').value = p ? '' : DEFAULT_START;
    $('starturl-input').placeholder = p ? 'Пусто — не менять' : DEFAULT_START;
    if (p) {
      pf().name.value = p.name || '';
      pf().notes.value = p.remark || '';
      pf().tags.value = (p.tags || []).join(', ');
    }
    show('form');
    $('pform').scrollTop = 0;
    // группы
    const sel = $('group-select');
    sel.innerHTML = '<option value="">Загружаю…</option>';
    if (caps.groupsLabel) {
      try {
        const r = await api(`/api/b/${b.id}/groups`);
        const cur = p ? p.group : '';
        sel.innerHTML = (caps.groupRequired ? '' : `<option value="">${p ? 'Не менять' : 'Без группы'}</option>`) +
          r.groups.map((g) => `<option value="${esc(g.id)}" ${!p && false ? '' : g.name === cur ? 'selected' : ''}>${esc(g.name)}</option>`).join('') +
          '<option value="__new">＋ Новая группа…</option>';
        if (p && cur) sel.value = (r.groups.find((g) => g.name === cur) || {}).id || '';
      } catch (err) {
        sel.innerHTML = '<option value="">Без группы</option><option value="__new">＋ Новая группа…</option>';
      }
    }
  }
  $('group-select').onchange = () => {
    const isNew = $('group-select').value === '__new';
    $('f-newgroup').classList.toggle('hidden', !isNew);
    if (isNew) pf().newGroup.focus();
  };
  $('cookies-paste').onclick = async () => {
    try { $('cookies-input').value = await navigator.clipboard.readText(); } catch (_) { toast('Нажми на поле и вставь вручную', 3000); $('cookies-input').focus(); }
  };
  $('cookies-file').onchange = async (e) => {
    const f = e.target.files[0];
    if (f) { $('cookies-input').value = await f.text(); toast(`Файл ${f.name} загружен`); }
  };

  $('pform').onsubmit = async (e) => {
    e.preventDefault();
    const f = pf();
    const b = bInfo(browserFilter);
    const groupVal = f.groupId.value;
    const body = {
      name: f.name.value,
      groupId: groupVal === '__new' ? '' : groupVal,
      newGroup: groupVal === '__new' ? f.newGroup.value : '',
      notes: f.notes.value,
      tags: f.tags.value,
      os: formOs,
      proxy: f.proxy.value,
      proxyType: formPt,
      cookies: f.cookies.value,
      login: f.login.value,
      password: f.password.value,
      twofa: f.twofa.value,
      startUrl: f.startUrl.value,
    };
    if (!editing && !body.name.trim()) { toast('Укажи название профиля', 2500); f.name.focus(); return; }
    if (groupVal === '__new' && !body.newGroup.trim()) { toast('Напиши название новой группы', 2500); return; }
    const btn = $('pform-submit');
    btn.disabled = true;
    btn.textContent = editing ? 'Сохраняю…' : 'Создаю…';
    try {
      if (editing) {
        const r = await api(`/api/b/${b.id}/profiles/${encodeURIComponent(editing.id)}`, { method: 'PATCH', body });
        toast(r.warning || 'Изменения сохранены', r.warning ? 5000 : 2500);
      } else {
        const r = await api(`/api/b/${b.id}/profiles`, { method: 'POST', body });
        toast(r.warning || 'Профиль создан', r.warning ? 5000 : 2500);
        // показываем сразу, не дожидаясь обновления списка из антидетекта
        const gName = body.newGroup || ($('group-select').selectedOptions[0] && body.groupId ? $('group-select').selectedOptions[0].text : '');
        profiles.push({ id: r.id, browser: b.id, serial: '', name: body.name.trim(), group: gName, tags: [], remark: body.notes, ip: '', open: !!r.opened });
        renderGroups(); renderProfiles();
      }
      try { tg && tg.HapticFeedback.notificationOccurred('success'); } catch (_) {}
      show('list');
      loadProfiles(true);
    } catch (err) {
      try { tg && tg.HapticFeedback.notificationOccurred('error'); } catch (_) {}
      toast(err.message, 5000);
      if (err.code === 'limit') showPaywall('limit');
      btn.disabled = false;
      btn.textContent = editing ? 'Сохранить изменения' : 'Создать профиль';
    }
  };

  // ================= инвайт =================
  function showInvite(info) {
    show('invite');
    $('invite-input').value = inviteFromUrl || '';
    const notes = [];
    if (info && info.registrationOpen === false) notes.push('Регистрация сейчас закрыта.');
    if (info && info.adminContact) notes.push(`Нет кода? Напиши ${info.adminContact}`);
    $('invite-note').textContent = notes.join(' ');
  }
  $('invite-form').onsubmit = async (e) => {
    e.preventDefault();
    const code = $('invite-input').value.trim();
    if (!code) return toast('Введи код приглашения', 2500);
    $('invite-submit').disabled = true;
    $('invite-submit').textContent = 'Проверяю…';
    try {
      await auth(code);
      try { tg && tg.HapticFeedback.notificationOccurred('success'); } catch (_) {}
      toast('Доступ активирован 🎉');
      route();
    } catch (err) {
      try { tg && tg.HapticFeedback.notificationOccurred('error'); } catch (_) {}
      toast(err.message, 4000);
    }
    $('invite-submit').disabled = false;
    $('invite-submit').textContent = 'Активировать';
  };

  function route() {
    if (!me.access.active) return showPaywall(me.access.reason);
    if (!me.agent.paired) return showPair();
    return showHome();
  }

  // ================= подключение ПК =================
  let pairTimer = null;
  let pairData = null;
  function stopPairPolling() { clearInterval(pairTimer); pairTimer = null; }

  let pairOS = 'win';
  let pairMethod = '';
  const PAIR_METHODS = {
    win: [
      { id: 'bat', title: 'Скрипт (.bat)', sub: 'Проще всего. Нужен Node.js', ready: true },
      { id: 'exe', title: 'Программа (.exe)', sub: 'Без установки Node, один файл', ready: false, note: 'Готовим установщик в один клик: сам стартует с Windows и подписан, чтобы не было предупреждения «неизвестный издатель». Пока пользуйся скриптом .bat.' },
      { id: 'cloud', title: 'Облако', sub: 'Ничего не ставить на ПК', ready: false, note: 'Антидетекты будут работать на нашем сервере — свой компьютер не нужен совсем. Подключим на платном облачном тарифе.' },
    ],
    mac: [
      { id: 'command', title: 'Скрипт (.command)', sub: 'Проще всего. Нужен Node.js', ready: true },
      { id: 'app', title: 'Программа (.app)', sub: 'Без установки Node', ready: false, note: 'Готовим подписанное приложение с автозапуском, чтобы открывалось без предупреждения macOS. Пока пользуйся скриптом .command.' },
      { id: 'cloud', title: 'Облако', sub: 'Ничего не ставить на Mac', ready: false, note: 'Антидетекты будут работать на нашем сервере — свой Mac не нужен совсем. Подключим на платном облачном тарифе.' },
    ],
  };
  function showPair() {
    show('pair');
    renderPairMethods();
    selectPairMethod(PAIR_METHODS[pairOS][0].id);
  }
  function renderPairMethods() {
    document.querySelectorAll('#pair-os button').forEach((b) => b.classList.toggle('on', b.dataset.os === pairOS));
    $('pair-methods').innerHTML = PAIR_METHODS[pairOS].map((m) => `
      <button class="pair-m ${m.id === pairMethod ? 'on' : ''}" data-m="${m.id}">
        <div class="grow"><div class="t">${esc(m.title)}${m.ready ? '' : ' <span class="soon">скоро</span>'}</div><div class="u">${esc(m.sub)}</div></div>
        <svg class="chev"><use href="#i-fwd"/></svg>
      </button>`).join('');
  }
  $('pair-os').onclick = (e) => { const b = e.target.closest('button'); if (!b) return; haptic(); pairOS = b.dataset.os; pairMethod = ''; renderPairMethods(); selectPairMethod(PAIR_METHODS[pairOS][0].id); };
  $('pair-methods').onclick = (e) => { const b = e.target.closest('.pair-m'); if (b) { haptic(); selectPairMethod(b.dataset.m); } };

  function selectPairMethod(id) {
    pairMethod = id;
    renderPairMethods();
    const m = PAIR_METHODS[pairOS].find((x) => x.id === id);
    const det = $('pair-detail');
    if (!m.ready) { stopPairPolling(); det.innerHTML = `<div class="panel-note">${esc(m.note)}</div>`; return; }
    const isMac = pairOS === 'mac';
    const file = isMac ? 'LazyBuyer-Agent.command' : 'LazyBuyer-Agent.bat';
    const openStep = isMac
      ? `Распакуй архив и дважды кликни <b>${file}</b>. Если macOS скажет «неустановленный разработчик» — правый клик по файлу → «Открыть» → «Открыть».`
      : `Распакуй архив и открой <b>${file}</b> — появится окно, которое попросит строку подключения.`;
    det.innerHTML = `
      <div class="group-list steps">
        <div class="step"><div class="grow"><b>Скачай агента</b><p>Нужен Node.js (nodejs.org, LTS) — ставится один раз.</p><button class="btn ghost small" id="pair-download">Скачать агент для ${isMac ? 'macOS' : 'Windows'}</button></div></div>
        <div class="step"><div class="grow"><b>Запусти</b><p>${openStep}</p></div></div>
        <div class="step"><div class="grow"><b>Вставь строку подключения</b><p>Скопируй и отправь её себе (например, в «Избранное» Telegram), вставь в окно агента и нажми Enter. Действует 15 минут.</p>
          <div class="connect-box" id="pair-connect">…</div>
          <div class="qrow" style="margin-top:8px"><button class="btn primary" id="pair-copy">Скопировать</button><button class="btn ghost" id="pair-new">Новая строка</button></div>
        </div></div>
      </div>
      <div class="waiting" id="pair-wait" style="margin-top:16px"><i></i><span>Жду, когда компьютер подключится…</span></div>`;
    $('pair-download').onclick = () => {
      const url = isMac ? (pairData && pairData.downloadMac) : (pairData && pairData.download);
      if (!url) return toast('Ссылка на агент пока недоступна', 3000);
      if (tg && tg.openLink) tg.openLink(url); else window.open(url, '_blank');
    };
    $('pair-copy').onclick = pairCopy;
    $('pair-new').onclick = () => { haptic(); newPairCode(); };
    newPairCode();
    startPairWatch();
  }
  function startPairWatch() {
    const wasHost = me.agent.paired ? me.agent.host + me.agent.lastSeen : '';
    stopPairPolling();
    pairTimer = setInterval(async () => {
      try {
        const m = await refreshMe();
        if (m.agent.online && m.agent.host + m.agent.lastSeen !== wasHost) {
          stopPairPolling();
          const w = $('pair-wait');
          if (w) { w.classList.add('ok'); w.querySelector('span').textContent = `Подключено: ${m.agent.host}`; }
          try { tg && tg.HapticFeedback.notificationOccurred('success'); } catch (_) {}
          setTimeout(showHome, 1200);
        }
      } catch (_) {}
    }, 3000);
  }
  async function newPairCode() {
    const el = $('pair-connect'); if (el) el.textContent = '…';
    try {
      pairData = await api('/api/me/pair', { method: 'POST' });
      const e2 = $('pair-connect'); if (e2) e2.textContent = pairData.connect;
    } catch (e) { toast(e.message, 4000); }
  }
  async function pairCopy() {
    if (!pairData) return;
    haptic();
    try { await navigator.clipboard.writeText(pairData.connect); toast('Скопировано. Отправь себе на компьютер'); }
    catch (_) { if (tg && tg.openTelegramLink) tg.openTelegramLink('https://t.me/share/url?url=' + encodeURIComponent(pairData.connect)); else toast('Выдели строку и скопируй вручную', 3000); }
  }

  // ================= настройки =================
  function setSegVal(id, v) { $(id).querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.v === v)); }
  async function saveSettings() {
    ls('lb-theme', settings.theme);
    ls('lb-accent', settings.accent);
    ls('lb-font', settings.font);
    ls('lb-fs', settings.fontSize);
    try { await api('/api/me/settings', { method: 'POST', body: settings }); } catch (_) {}
  }
  $('theme-seg').onclick = (e) => {
    const b = e.target.closest('button'); if (!b) return;
    haptic(); settings.theme = b.dataset.v; setSegVal('theme-seg', settings.theme); applyTheme(); saveSettings();
  };
  $('fontfam-seg').onclick = (e) => {
    const b = e.target.closest('button'); if (!b) return;
    haptic(); settings.font = b.dataset.v; setSegVal('fontfam-seg', settings.font); applyFontFamily(); saveSettings();
  };
  $('font-seg').onclick = (e) => {
    const b = e.target.closest('button'); if (!b) return;
    haptic(); settings.fontSize = b.dataset.v; setSegVal('font-seg', settings.fontSize); applyFont(); saveSettings();
  };
  // ряд акцентных кружков строим один раз
  $('accent-row').innerHTML = ACCENTS.map((a) => `<button type="button" class="swatch" data-a="${a.id}" style="background:${a.c}" aria-label="${a.id}"></button>`).join('');
  function markAccent() { $('accent-row').querySelectorAll('.swatch').forEach((s) => s.classList.toggle('on', s.dataset.a === settings.accent)); }
  $('accent-row').onclick = (e) => {
    const b = e.target.closest('.swatch'); if (!b) return;
    haptic(); settings.accent = b.dataset.a; markAccent(); applyAccent(); saveSettings();
  };
  const fmtDate = (t) => new Date(t).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' });
  const plural = (n, one, few, many) => {
    const m10 = n % 10, m100 = n % 100;
    if (m10 === 1 && m100 !== 11) return one;
    if (m10 >= 2 && m10 <= 4 && (m100 < 10 || m100 >= 20)) return few;
    return many;
  };
  const ago = (t) => {
    if (!t) return '';
    const m = Math.round((Date.now() - t) / 60000);
    return m < 1 ? 'только что' : m < 60 ? `${m} мин назад` : m < 1440 ? `${Math.round(m / 60)} ч назад` : fmtDate(t);
  };
  // шапку пользователя можно нарисовать сразу из Telegram, не дожидаясь сервера
  function renderProfileHead() {
    const name = (me && me.name) || (tgUser && [tgUser.first_name, tgUser.last_name].filter(Boolean).join(' ')) || 'Пользователь';
    const handle = (me && me.username) || (tgUser && tgUser.username) || '';
    const id = (me && me.id) || (tgUser && tgUser.id) || '';
    $('pf-name').textContent = name;
    $('pf-handle').textContent = handle ? '@' + handle : (id ? 'ID ' + id : '');
    const ava = $('pf-ava');
    const photo = tgUser && tgUser.photo_url;
    if (photo) { ava.style.backgroundImage = `url("${photo}")`; ava.textContent = ''; }
    else { ava.style.backgroundImage = ''; ava.textContent = (name.trim()[0] || 'L').toUpperCase(); }
    $('acc-name').textContent = name;
    $('acc-handle').textContent = handle ? '@' + handle : '—';
    $('acc-id').textContent = id || '—';
  }
  function renderSubscription() {
    const pl = me.plan;
    const active = me.access.active;
    $('sub-name').textContent = pl ? pl.name : 'Нет тарифа';
    const planLabel = pl ? pl.name : 'Нет тарифа';
    $('pf-plan').textContent = me.isAdmin ? 'Админ' : planLabel;
    $('pf-plan').classList.toggle('hidden', false);
    $('pf-plan').classList.toggle('off', !active && !me.isAdmin);
    const days = $('sub-days');
    days.classList.add('hidden'); days.classList.remove('warn', 'danger');
    const bar = $('sub-bar'); bar.classList.add('hidden'); bar.classList.remove('warn', 'danger');
    if (!active && !me.isAdmin) {
      $('sub-until').textContent = me.access.reason === 'expired' ? 'Подписка закончилась' : 'Подписка не активна';
    } else if (me.isAdmin) {
      $('sub-until').textContent = 'Админ — без ограничений';
    } else if (me.planUntil) {
      const left = Math.ceil((me.planUntil - Date.now()) / 86400000);
      $('sub-until').textContent = `Действует до ${fmtDate(me.planUntil)}`;
      days.classList.remove('hidden');
      $('sub-days-n').textContent = Math.max(0, left);
      $('sub-days-l').textContent = plural(Math.max(0, left), 'день', 'дня', 'дней');
      if (left <= 3) days.classList.add('danger'); else if (left <= 7) days.classList.add('warn');
      const period = pl && pl.periodDays;
      if (period) {
        bar.classList.remove('hidden');
        bar.firstElementChild.style.width = Math.max(4, Math.min(100, (left / period) * 100)) + '%';
        if (left <= 3) bar.classList.add('danger'); else if (left <= 7) bar.classList.add('warn');
      }
    } else {
      $('sub-until').textContent = pl ? 'Бессрочно' : 'Выбери тариф, чтобы открывать профили';
    }
    const max = pl ? pl.maxProfiles : 0;
    $('sub-usage').classList.toggle('hidden', !max);
    if (max) $('sub-usage').firstElementChild.style.width = Math.min(100, (me.profilesUsed / max) * 100) + '%';
    $('sub-usage-text').textContent = max ? `Профилей: ${me.profilesUsed} из ${max}` : pl ? 'Профили без лимита' : '';
    $('sub-upgrade').textContent = active && !me.isAdmin && me.planUntil ? 'Продлить подписку' : 'Тарифы и продление';
  }
  async function showSettings() {
    show('settings');
    setSegVal('theme-seg', settings.theme);
    setSegVal('fontfam-seg', settings.font);
    setSegVal('font-seg', settings.fontSize);
    markAccent();
    $('hidden-toggle').checked = !!settings.hiddenProfiles;
    renderProfileHead();
    try { await refreshMe(); } catch (_) {}
    renderProfileHead();
    $('hidden-toggle').checked = !!settings.hiddenProfiles;
    const a = me.agent;
    $('pc-dot').classList.toggle('on', a.online);
    $('pc-name').textContent = a.paired ? a.host || 'Мой ПК' : 'ПК не подключён';
    $('pc-status').textContent = !a.paired ? 'Подключи агента, чтобы видеть профили' : a.online ? `В сети${a.version ? ' · агент ' + a.version : ''}` : `Не в сети${a.lastSeen ? ', был ' + ago(a.lastSeen) : ''}`;
    $('pc-unpair').classList.toggle('hidden', !a.paired);
    $('pc-pair').querySelector('.t').textContent = a.paired ? 'Подключить другой ПК' : 'Подключить ПК';
    renderSubscription();
    $('admin-block').classList.toggle('hidden', !me.isAdmin);
    $('about').textContent = `LazyBuyer · ID ${me.id}`;
  }
  $('home-settings').onclick = () => { haptic(); showSettings(); };
  $('hidden-toggle').onchange = () => {
    haptic();
    settings.hiddenProfiles = $('hidden-toggle').checked;
    ls('lb-hidden', settings.hiddenProfiles ? '1' : '0');
    saveSettings();
    toast(settings.hiddenProfiles ? 'Новые профили будут открываться без окна на ПК' : 'Профили будут открываться обычным окном на ПК', 3000);
  };
  $('pc-pair').onclick = () => { haptic(); showPair(); };
  $('pc-unpair').onclick = async () => {
    if (!(await confirmAsync('Отключить этот ПК от аккаунта? Агент на нём перестанет работать, пока не подключишь его заново.'))) return;
    try { await api('/api/me/unpair', { method: 'POST' }); await refreshMe(); toast('ПК отключён'); showSettings(); } catch (e) { toast(e.message, 4000); }
  };
  $('sub-upgrade').onclick = () => { haptic(); showPaywall(); };
  $('open-admin').onclick = () => { location.href = '/admin.html#s=' + encodeURIComponent(token); };

  // ================= тарифы =================
  const REASONS = {
    expired: ['Подписка закончилась', 'Продли тариф, чтобы снова открывать профили. Твои профили и настройки на месте.'],
    no_plan: ['Нет активного тарифа', 'Выбери тариф, чтобы пользоваться LazyBuyer.'],
    banned: ['Доступ заблокирован', 'Если это ошибка — напиши администратору.'],
    limit: ['Нужно больше профилей', 'На текущем тарифе лимит профилей. На тарифе выше их больше.'],
  };
  async function showPaywall(reason) {
    show('paywall');
    const r = REASONS[reason];
    $('paywall-reason').innerHTML = r ? `<div class="banner ${reason === 'limit' ? 'info' : ''}"><span><b>${r[0]}</b><br>${r[1]}</span></div>` : '';
    $('paywall-plans').innerHTML = '<div class="empty">Загружаю тарифы…</div>';
    try {
      const d = await api('/api/plans');
      const cur = me && me.plan ? me.plan.id : '';
      $('paywall-plans').innerHTML = `<h2 class="sec-title">Тарифы</h2><div class="group-list">` + d.plans.map((p) => `
        <div class="plan-card">
          <div class="pn"><b>${esc(p.name)}${p.id === cur ? '<span class="plan-badge">твой</span>' : ''}</b>
            <span class="price">${p.priceStars ? '⭐ ' + p.priceStars : ''}${p.priceStars && p.priceUsd ? ' · ' : ''}${p.priceUsd ? '$' + p.priceUsd : ''}${!p.priceStars && !p.priceUsd ? 'бесплатно' : ''}</span></div>
          <div class="lim">${p.maxProfiles ? `До ${p.maxProfiles} профилей` : 'Без лимита профилей'}${p.periodDays ? ` · ${p.periodDays} дней` : ''}${p.note ? ' · ' + esc(p.note) : ''}</div>
          <div class="qrow"><button class="btn ghost" disabled>Telegram Stars — скоро</button><button class="btn ghost" disabled>Крипта — скоро</button></div>
        </div>`).join('') + '</div>';
      const c = d.adminContact;
      $('paywall-contact').innerHTML = c ? `Пока оплата не подключена — тариф выдаёт администратор. <a href="#" id="pw-contact">Написать ${esc(c)}</a>` : 'Пока оплата не подключена — тариф выдаёт администратор.';
      const link = $('pw-contact');
      if (link) link.onclick = (e) => {
        e.preventDefault();
        const u = c.startsWith('http') ? c : 'https://t.me/' + c.replace(/^@/, '');
        if (tg && tg.openTelegramLink && u.includes('t.me')) tg.openTelegramLink(u); else window.open(u, '_blank');
      };
    } catch (e) {
      $('paywall-plans').innerHTML = `<div class="empty">${esc(e.message)}</div>`;
    }
  }

  // ================= живой экран =================
  const stage = $('stage');
  const img = $('screen');
  let ws = null;
  let current = null; // профиль
  let wantOpen = false;
  let frame = { w: 0, h: 0 };
  let tabs = [];
  let currentTab = null;
  // вид: z — зум относительно «по ширине», tx/ty — сдвиг картинки
  const view = { z: 1, tx: 0, ty: 0 };
  let viewHeadless = false;
  let quality = Number(localStorage.getItem('q') || 60);

  function vstatus(text) { $('v-status').textContent = text || ''; }

  function openViewer(p) {
    current = p;
    show('viewer');
    img.removeAttribute('src');
    frame = { w: 0, h: 0 };
    viewHeadless = false;
    view.z = 1; view.tx = 0; view.ty = 0;
    $('t-zoom').textContent = '1×';
    $('url').value = '';
    wantOpen = true;
    connect();
  }

  function closeViewer() {
    wantOpen = false;
    if (ws) { try { ws.close(); } catch (_) {} ws = null; }
    show('list');
    $('keys').classList.add('hidden');
    $('t-kbd').classList.remove('on');
    $('kbd').blur();
    if (current) { current.open = true; renderGroups(); renderProfiles(); }
    current = null;
  }
  $('v-back').onclick = closeViewer;

  function connect() {
    vstatus(`Запускаю ${bInfo(current.browser).label}: ${current.name || current.id}…`);
    const w = Math.min(2560, Math.round(stage.clientWidth * (window.devicePixelRatio || 1) * 2));
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const aspect = (stage.clientHeight / Math.max(1, stage.clientWidth)).toFixed(2);
    const sock = new WebSocket(`${proto}://${location.host}/ws?token=${token}&browser=${current.browser}&profile=${encodeURIComponent(current.id)}&w=${w}&q=${quality}&aspect=${aspect}`);
    ws = sock;
    sock.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      switch (m.t) {
        case 'frame': return onFrame(m);
        case 'status': return vstatus(m.text);
        case 'error': vstatus('Ошибка: ' + m.text); wantOpen = false; return;
        case 'toast': return toast(m.text, 3500);
        case 'tabs': return onTabs(m);
        case 'closed': vstatus('Браузер профиля закрыт'); wantOpen = false; return;
        case 'replaced': vstatus('Профиль открыт в другом окне'); wantOpen = false; return;
        case 'dialog': return onDialog(m);
        case 'mode': viewHeadless = !!m.headless; layout(); return;
      }
    };
    sock.onclose = (ev) => {
      if (ws !== sock) return;
      if (ev.code === 4001) { auth().then(() => wantOpen && connect()).catch((e) => vstatus(e.message)); return; }
      if (wantOpen) { vstatus('Связь потеряна, переподключаюсь…'); setTimeout(() => wantOpen && ws === sock && connect(), 1500); }
    };
  }
  const send = (o) => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(o)); };

  function onFrame(m) {
    const sizeChanged = m.w !== frame.w || m.h !== frame.h;
    frame = { w: m.w, h: m.h };
    img.onload = () => {
      send({ t: 'ack' });
      if (sizeChanged) layout();
    };
    img.onerror = () => send({ t: 'ack' });
    img.src = 'data:image/jpeg;base64,' + m.d;
    if (sizeChanged) layout();
    vstatus('');
  }

  function onTabs(m) {
    tabs = m.tabs;
    currentTab = m.current;
    $('tab-count').textContent = tabs.length;
    const t = tabs.find((x) => x.targetId === currentTab);
    if (t && document.activeElement !== $('url')) $('url').value = t.url === 'about:blank' ? '' : t.url;
    if (!$('sheet').classList.contains('hidden') && $('sheet-title').textContent === 'Вкладки') showTabs();
  }

  function onDialog(m) {
    const text = (m.kind === 'beforeunload' ? 'Покинуть страницу? Изменения могут не сохраниться.' : m.message) || '';
    if (m.kind === 'alert') {
      tg ? tg.showAlert(text.slice(0, 250), () => send({ t: 'dialog', accept: true })) : (alert(text), send({ t: 'dialog', accept: true }));
    } else if (m.kind === 'prompt') {
      const v = window.prompt(text, m.defaultPrompt || '');
      send({ t: 'dialog', accept: v !== null, text: v || '' });
    } else {
      confirmAsync(text.slice(0, 250)).then((ok) => send({ t: 'dialog', accept: ok }));
    }
  }

  // ---- геометрия ----
  function baseScale() { return frame.w ? stage.clientWidth / frame.w : 1; }
  function dispScale() { return baseScale() * view.z; }
  function clampView() {
    const s = dispScale();
    const dw = frame.w * s, dh = frame.h * s;
    const sw = stage.clientWidth, sh = stage.clientHeight;
    view.tx = dw <= sw ? (sw - dw) / 2 : Math.min(0, Math.max(sw - dw, view.tx));
    view.ty = dh <= sh ? 0 : Math.min(0, Math.max(sh - dh, view.ty));
  }
  function layout() {
    if (!frame.w) return;
    clampView();
    const s = dispScale();
    img.style.width = frame.w + 'px';
    img.style.height = frame.h + 'px';
    img.style.transform = `translate(${view.tx}px, ${view.ty}px) scale(${s})`;
    // окно ПК слишком широкое для телефона — предложить сузить
    $('fit-hint').classList.toggle('hidden', viewHeadless || !(view.z === 1 && frame.h * s < stage.clientHeight * 0.6));
  }
  function fitWindow(on) {
    const r = stage.getBoundingClientRect();
    send({ t: on ? 'fitwindow' : 'restorewindow', aspect: r.height / r.width });
    view.z = 1; $('t-zoom').textContent = '1×';
  }
  $('fit-hint').onclick = () => { haptic(); fitWindow(true); };
  window.addEventListener('resize', layout);
  if (tg) tg.onEvent('viewportChanged', layout);

  function toNorm(clientX, clientY) {
    const r = stage.getBoundingClientRect();
    const s = dispScale();
    return { x: (clientX - r.left - view.tx) / s / frame.w, y: (clientY - r.top - view.ty) / s / frame.h };
  }
  function zoomAt(newZ, cx, cy) {
    newZ = Math.max(1, Math.min(5, newZ));
    const r = stage.getBoundingClientRect();
    const px = cx - r.left, py = cy - r.top;
    const s0 = dispScale();
    const fx = (px - view.tx) / s0, fy = (py - view.ty) / s0;
    view.z = newZ;
    const s1 = dispScale();
    view.tx = px - fx * s1;
    view.ty = py - fy * s1;
    $('t-zoom').textContent = (Math.round(view.z * 10) / 10) + '×';
    layout();
  }

  // ---- жесты ----
  // 1 палец: тап = клик; ведение = сдвиг увеличенной картинки, а когда край — прокрутка страницы
  // 2 пальца: щипок = зум, ведение = сдвиг
  // долгое нажатие = навести курсор (подсказки/меню при наведении)
  const pts = new Map();
  let g = null;
  let wheelAcc = { dx: 0, dy: 0, x: 0, y: 0, raf: 0 };

  function flushWheel() {
    wheelAcc.raf = 0;
    if (Math.abs(wheelAcc.dx) < 0.5 && Math.abs(wheelAcc.dy) < 0.5) return;
    send({ t: 'wheel', x: wheelAcc.x, y: wheelAcc.y, dx: Math.round(wheelAcc.dx), dy: Math.round(wheelAcc.dy) });
    wheelAcc.dx = 0; wheelAcc.dy = 0;
  }
  function queueWheel(n, dx, dy) {
    wheelAcc.x = n.x; wheelAcc.y = n.y;
    wheelAcc.dx += dx; wheelAcc.dy += dy;
    if (!wheelAcc.raf) wheelAcc.raf = requestAnimationFrame(() => setTimeout(flushWheel, 16));
  }

  stage.addEventListener('pointerdown', (e) => {
    if (!frame.w || e.target.closest('button')) return;
    stage.setPointerCapture(e.pointerId);
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pts.size === 1) {
      g = { mode: 'tap', sx: e.clientX, sy: e.clientY, lx: e.clientX, ly: e.clientY, t: Date.now() };
      g.lp = setTimeout(() => {
        if (g && g.mode === 'tap') {
          g.mode = 'hover';
          haptic('medium');
          send({ t: 'hover', ...toNorm(g.sx, g.sy) });
        }
      }, 550);
    } else if (pts.size === 2) {
      if (g) clearTimeout(g.lp);
      const [a, b] = [...pts.values()];
      g = { mode: 'pinch', d: Math.hypot(a.x - b.x, a.y - b.y), z: view.z, cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2 };
    }
  });

  stage.addEventListener('pointermove', (e) => {
    if (!pts.has(e.pointerId) || !g) return;
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (g.mode === 'pinch' && pts.size >= 2) {
      const [a, b] = [...pts.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      const cx = (a.x + b.x) / 2, cy = (a.y + b.y) / 2;
      view.tx += cx - g.cx; view.ty += cy - g.cy;
      g.cx = cx; g.cy = cy;
      zoomAt(g.z * (d / g.d), cx, cy);
      return;
    }
    if (g.mode === 'tap' && Math.hypot(e.clientX - g.sx, e.clientY - g.sy) > 8) {
      clearTimeout(g.lp);
      g.mode = 'drag';
    }
    if (g.mode === 'drag') {
      const dx = e.clientX - g.lx, dy = e.clientY - g.ly;
      g.lx = e.clientX; g.ly = e.clientY;
      const ox = view.tx, oy = view.ty;
      view.tx += dx; view.ty += dy;
      layout();
      const restX = dx - (view.tx - ox), restY = dy - (view.ty - oy);
      if (restX || restY) {
        const s = dispScale();
        queueWheel(toNorm(e.clientX, e.clientY), -restX / s, -restY / s);
      }
    }
  });

  function endPointer(e) {
    if (!pts.has(e.pointerId)) return;
    pts.delete(e.pointerId);
    if (!g) return;
    if (g.mode === 'tap' && e.type === 'pointerup') {
      clearTimeout(g.lp);
      haptic('light');
      send({ t: 'tap', ...toNorm(g.sx, g.sy) });
      // если тапнули по полю ввода — пусть будет легко открыть клавиатуру
    }
    if (g.mode === 'pinch' && pts.size === 1) {
      const [a] = [...pts.values()];
      g = { mode: 'drag', lx: a.x, ly: a.y };
      return;
    }
    if (pts.size === 0) { clearTimeout(g.lp); g = null; }
  }
  stage.addEventListener('pointerup', endPointer);
  stage.addEventListener('pointercancel', endPointer);

  // колесо мыши (если открыли с ПК / планшета с мышкой)
  stage.addEventListener('wheel', (e) => {
    e.preventDefault();
    if (e.ctrlKey) return zoomAt(view.z * (e.deltaY < 0 ? 1.1 : 0.9), e.clientX, e.clientY);
    queueWheel(toNorm(e.clientX, e.clientY), e.deltaX / view.z, e.deltaY / view.z);
  }, { passive: false });

  // ---- панель ----
  $('t-back').onclick = () => { haptic(); send({ t: 'back' }); };
  $('t-fwd').onclick = () => { haptic(); send({ t: 'fwd' }); };
  $('t-reload').onclick = () => { haptic(); send({ t: 'reload' }); };
  $('t-zoom').onclick = () => {
    haptic();
    const steps = [1, 2, 3];
    const next = steps.find((s) => s > view.z + 0.05) || 1;
    const r = stage.getBoundingClientRect();
    zoomAt(next, r.left, r.top + (view.z === 1 ? 0 : r.height / 2));
  };
  $('url-form').onsubmit = (e) => {
    e.preventDefault();
    send({ t: 'nav', url: $('url').value });
    $('url').blur();
  };
  $('url').onfocus = () => $('url').select();

  // ---- клавиатура ----
  const kbd = $('kbd');
  const SENT = '​​';
  kbd.value = SENT;
  $('t-kbd').onclick = () => {
    const open = $('keys').classList.toggle('hidden') === false;
    $('t-kbd').classList.toggle('on', open);
    if (open) { kbd.value = SENT; kbd.focus(); } else kbd.blur();
  };
  kbd.addEventListener('input', () => {
    const v = kbd.value;
    if (v.length < SENT.length) {
      for (let i = 0; i < SENT.length - v.length; i++) send({ t: 'key', key: 'Backspace' });
    } else {
      const added = v.replace(/​/g, '');
      if (added) send({ t: 'text', text: added });
    }
    kbd.value = SENT;
  });
  kbd.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); send({ t: 'key', key: 'Enter' }); }
  });
  $('keys').addEventListener('pointerdown', (e) => e.preventDefault()); // не терять фокус клавиатуры
  $('keys').onclick = async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    haptic();
    if (b.id === 'paste') {
      try {
        const text = await navigator.clipboard.readText();
        if (text) send({ t: 'text', text });
      } catch (_) {
        const text = window.prompt('Вставь текст сюда:');
        if (text) send({ t: 'text', text });
      }
      return;
    }
    send({ t: 'key', key: b.dataset.key });
  };

  // ---- вкладки ----
  function showTabs() {
    menuProfile = null;
    const rows = tabs
      .map((t) => `<div class="row ${t.targetId === currentTab ? 'active' : ''}" data-tab="${t.targetId}">
        <div class="grow"><div class="t">${esc(t.title || 'Без названия')}</div><div class="u">${esc(t.url)}</div></div>
        <button class="x" data-close="${t.targetId}" aria-label="Закрыть вкладку"><svg><use href="#i-close"/></svg></button></div>`)
      .join('');
    openSheet('Вкладки', `<div class="group-list">${rows}</div><button class="btn ghost big" id="newtab">Новая вкладка с Ads Manager</button>`);
  }
  $('v-tabs').onclick = () => { haptic(); showTabs(); };

  // ---------- меню живого экрана ----------
  const QUICK = [
    ['Ads Manager', 'https://adsmanager.facebook.com/adsmanager/manage/campaigns'],
    ['Business Manager', 'https://business.facebook.com/'],
    ['Биллинг и оплата', 'https://business.facebook.com/billing_hub/payment_settings'],
    ['Качество аккаунта', 'https://www.facebook.com/business-support-home/'],
    ['Facebook', 'https://www.facebook.com/'],
    ['Уведомления', 'https://www.facebook.com/notifications'],
  ];
  $('t-quick').onclick = () => {
    haptic();
    menuProfile = null;
    const links = QUICK.map(([n, u]) => `<button class="row" data-go="${esc(u)}"><div class="grow"><div class="t">${n}</div><div class="u">${esc(u.replace('https://', ''))}</div></div></button>`).join('');
    const q = [[40, 'Экономно'], [60, 'Обычно'], [80, 'Чётко']]
      .map(([v, n]) => `<button class="btn ${v === quality ? 'primary' : 'ghost'}" data-q="${v}">${n}</button>`).join('');
    openSheet('Меню', `
      <div class="group-list">${links}</div>
      <div class="group-list">
        <button class="row" data-fit="1"><div class="grow"><div class="t">Подогнать окно под телефон</div><div class="u">Окно на ПК станет узким, сайт — крупнее</div></div></button>
        <button class="row" data-fit="0"><div class="grow"><div class="t">Вернуть размер окна</div></div></button>
      </div>
      <div class="sheet-label">Качество картинки</div><div class="qrow">${q}</div>
      <div class="group-list"><button class="row danger" data-closeprofile="1"><div class="grow"><div class="t">Закрыть профиль на ПК</div></div></button></div>`);
  };

  $('sheet-body').onclick = async (e) => {
    const pm = e.target.closest('[data-pm]');
    if (pm && menuProfile) {
      const p = menuProfile;
      const act = pm.dataset.pm;
      haptic();
      if (act === 'open') { closeSheet(); return openViewer(p); }
      if (act === 'edit') { closeSheet(); return openForm(p); }
      if (act === 'cookies') return cookiesSheet(p);
      if (act === 'stop') { closeSheet(); return stopProfile(p); }
      if (act === 'ck-paste') {
        try { $('ck-text').value = await navigator.clipboard.readText(); } catch (_) { toast('Нажми на поле и вставь вручную', 3000); $('ck-text').focus(); }
        return;
      }
      if (act === 'ck-save') {
        const text = $('ck-text').value.trim();
        if (!text) return toast('Вставь куки', 2500);
        pm.disabled = true; pm.textContent = 'Загружаю…';
        try {
          const r = await api(`/api/b/${p.browser}/profiles/${encodeURIComponent(p.id)}/cookies`, { method: 'POST', body: { cookies: text } });
          closeSheet();
          p.open = true; renderProfiles();
          toast(`Загружено куки: ${r.count}`);
        } catch (err) { toast(err.message, 4500); pm.disabled = false; pm.textContent = 'Загрузить куки'; }
        return;
      }
      if (act === 'delete') {
        const ok = await confirmAsync(`Удалить профиль «${p.name || p.id}» из ${bInfo(p.browser).label}? Его данные удалятся в самом антидетекте.`);
        if (!ok) return;
        closeSheet();
        try {
          await api(`/api/b/${p.browser}/profiles/${encodeURIComponent(p.id)}`, { method: 'DELETE' });
          profiles = profiles.filter((x) => x !== p);
          renderGroups(); renderProfiles();
          toast('Профиль удалён');
        } catch (err) { toast(err.message, 4500); }
        return;
      }
    }
    const close = e.target.closest('[data-close]');
    if (close) { e.stopPropagation(); send({ t: 'closetab', targetId: close.dataset.close }); return; }
    const tab = e.target.closest('[data-tab]');
    if (tab) { send({ t: 'tab', targetId: tab.dataset.tab }); closeSheet(); return; }
    if (e.target.id === 'newtab') { send({ t: 'newtab', url: 'https://adsmanager.facebook.com/' }); closeSheet(); return; }
    const go = e.target.closest('[data-go]');
    if (go) { send({ t: 'nav', url: go.dataset.go }); closeSheet(); return; }
    const fit = e.target.closest('[data-fit]');
    if (fit) {
      fitWindow(fit.dataset.fit === '1');
      closeSheet(); return;
    }
    if (e.target.closest('[data-closeprofile]')) {
      const p = current;
      closeSheet();
      confirmAsync(`Закрыть профиль «${p.name || p.id}» на ПК?`).then(async (ok) => {
        if (!ok) return;
        try {
          wantOpen = false;
          await api(`/api/b/${p.browser}/profiles/${encodeURIComponent(p.id)}/stop`, { method: 'POST' });
          closeViewer();
          p.open = false;
          renderGroups(); renderProfiles();
          toast('Профиль закрыт');
        } catch (err) { toast(err.message, 4000); }
      });
      return;
    }
    const qb = e.target.closest('[data-q]');
    if (qb) {
      quality = Number(qb.dataset.q);
      localStorage.setItem('q', quality);
      send({ t: 'quality', q: quality });
      closeSheet(); toast('Качество: ' + qb.textContent);
    }
  };

  // ================= старт =================
  (async () => {
    try {
      await auth(inviteFromUrl);
      route();
    } catch (e) {
      if (e.needInvite) showInvite(e.info);
      else if (e.code === 'invite') { showInvite(null); toast(e.message, 4000); }
      else { show('boot'); $('boot-text').textContent = e.message; }
    }
    setInterval(() => {
      if (!token || document.hidden) return;
      api('/api/ping', { method: 'POST' }).catch(() => {});
      if (screen === 'home') loadHome();
      else if (screen === 'list') loadProfiles(false);
    }, 30000);
  })();
})();
