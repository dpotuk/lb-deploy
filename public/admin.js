(() => {
  'use strict';
  const tg = window.Telegram && window.Telegram.WebApp && window.Telegram.WebApp.initData ? window.Telegram.WebApp : null;
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const ss = (k, v) => { try { if (v === undefined) return sessionStorage.getItem(k); sessionStorage.setItem(k, v); } catch (_) {} return null; };

  // ---- тема/размер — как в приложении ----
  let theme = 'auto';
  let fs = 'normal';
  try { theme = localStorage.getItem('lb-theme') || 'auto'; fs = localStorage.getItem('lb-fs') || 'normal'; } catch (_) {}
  const dark = theme === 'dark' || (theme === 'auto' && (tg ? tg.colorScheme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches));
  document.documentElement.classList.toggle('dark', dark);
  if (fs !== 'normal') document.documentElement.classList.add(fs === 'small' ? 'fs-small' : 'fs-large');
  if (tg) {
    tg.ready();
    tg.expand();
    tg.BackButton.show();
    tg.BackButton.onClick(() => (location.href = '/'));
  }

  let token = null;
  let plans = [];
  let botUsername = '';

  function toast(text, ms = 2600) {
    const t = $('toast');
    t.textContent = text;
    t.classList.remove('hidden');
    clearTimeout(toast.t);
    toast.t = setTimeout(() => t.classList.add('hidden'), ms);
  }
  async function api(path, opts = {}) {
    const r = await fetch(path, {
      method: opts.method || 'GET',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: opts.body ? JSON.stringify(opts.body) : undefined,
    });
    const j = await r.json().catch(() => ({}));
    if (r.status === 401 || r.status === 403) {
      ss('lb-admin', '');
      showLogin(r.status === 403 ? 'Этот аккаунт не админ.' : null);
      throw new Error(j.error || 'Нет доступа');
    }
    if (!r.ok) throw new Error(j.error || 'Ошибка ' + r.status);
    return j;
  }
  const confirmAsync = (text) => new Promise((res) => (tg && tg.showConfirm ? tg.showConfirm(text, res) : res(confirm(text))));

  // ---- вход ----
  function showLogin(text) {
    $('app').classList.add('hidden');
    $('login').classList.remove('hidden');
    if (text) $('login-text').innerHTML = esc(text) + ' Отправь боту <b>/admin</b>.';
  }
  async function login() {
    const h = new URLSearchParams(location.hash.slice(1));
    history.replaceState(null, '', location.pathname); // не оставлять токен в адресе
    if (h.get('s')) token = h.get('s');
    else if (h.get('t')) {
      const r = await fetch('/api/admin-link', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ t: h.get('t') }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) return showLogin(j.error || 'Ссылка устарела.');
      token = j.token;
    } else token = ss('lb-admin');
    if (!token && tg) {
      const r = await fetch('/api/auth', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ initData: tg.initData }) });
      const j = await r.json().catch(() => ({}));
      token = j.token;
    }
    if (!token) return showLogin();
    ss('lb-admin', token);
    try {
      await api('/api/admin/stats');
    } catch (_) {
      return;
    }
    $('login').classList.add('hidden');
    $('app').classList.remove('hidden');
    plans = (await api('/api/admin/plans')).plans;
    go('overview');
  }

  // ---- навигация ----
  let tab = 'overview';
  const loaders = {};
  function go(t) {
    tab = t;
    document.querySelectorAll('#nav button').forEach((b) => b.classList.toggle('on', b.dataset.tab === t));
    document.querySelectorAll('[data-pane]').forEach((p) => p.classList.toggle('hidden', p.dataset.pane !== t));
    window.scrollTo(0, 0);
    loaders[t] && loaders[t]();
  }
  $('nav').onclick = (e) => {
    const b = e.target.closest('button');
    if (b) go(b.dataset.tab);
  };

  // ---- форматирование ----
  const fmtDate = (t) => (t ? new Date(t).toLocaleDateString('ru-RU', { day: 'numeric', month: 'short', year: 'numeric' }) : '');
  const ago = (t) => {
    if (!t) return 'не заходил';
    const m = Math.round((Date.now() - t) / 60000);
    return m < 2 ? 'онлайн' : m < 60 ? `${m} мин назад` : m < 1440 ? `${Math.round(m / 60)} ч назад` : `${Math.round(m / 1440)} дн назад`;
  };
  const initials = (u) => (u.name || u.username || String(u.id)).trim().slice(0, 1).toUpperCase();
  function planPill(u) {
    if (u.banned) return '<span class="pl off">Бан</span>';
    if (!u.active) return `<span class="pl off">${u.reason === 'expired' ? 'Истекла' : 'Нет тарифа'}</span>`;
    return `<span class="pl">${esc(u.planName)}</span>`;
  }
  function userRow(u) {
    const sub = [u.username ? '@' + u.username : 'ID ' + u.id, u.paired ? (u.agentOnline ? `ПК ${u.agentHost} в сети` : 'ПК не в сети') : 'ПК не подключён'].join(', ');
    return `<button class="urow" data-uid="${u.id}">
      <div class="av ${u.online ? 'on' : ''}">${esc(initials(u))}</div>
      <div class="grow"><div class="t">${esc(u.name || 'Без имени')}${u.admin ? ' <span class="pl gray">админ</span>' : ''}</div><div class="s">${esc(sub)}</div></div>
      <div class="right">${planPill(u)}<div class="s">${u.planUntil ? 'до ' + fmtDate(u.planUntil) : ago(u.lastSeen)}</div></div>
    </button>`;
  }

  // ---- обзор ----
  let ovTimer;
  loaders.overview = async () => {
    clearInterval(ovTimer);
    const draw = async () => {
      if (tab !== 'overview') return clearInterval(ovTimer);
      const s = await api('/api/admin/stats');
      $('tiles').innerHTML = [
        ['hl', s.online, 'онлайн сейчас'],
        ['', s.users, 'пользователей'],
        ['', s.agentsOnline, 'ПК в сети'],
        ['', s.active, 'с активной подпиской'],
        ['', s.newToday, 'новых сегодня'],
        ['', s.newWeek, 'новых за 7 дней'],
        ['', s.expiringSoon, 'истекают за 3 дня'],
        ['', s.expired, 'подписка закончилась'],
      ].map(([c, v, l]) => `<div class="tile ${c}"><b>${v}</b><span>${l}</span></div>`).join('');
      const pct = s.freeSlots ? Math.min(100, (s.freeUsed / s.freeSlots) * 100) : 100;
      $('free-box').innerHTML = `<b style="font-size:1.4rem">${s.freeUsed}</b> <span class="muted">из ${s.freeSlots} занято</span>
        <div class="bar-meter"><i style="width:${pct}%"></i></div><div class="muted">Осталось ${Math.max(0, s.freeSlots - s.freeUsed)} мест</div>`;
      $('plans-box').innerHTML = s.byPlan.map((p) => `<div class="kv"><span>${esc(p.name)}</span><b>${p.count}</b></div>`).join('');
      $('recent-box').innerHTML = s.recent.length ? s.recent.map(userRow).join('') : '<div class="empty">Пока никого — создай инвайты и раздай их.</div>';
      $('pub-url').textContent = s.publicUrl || 'Адрес ещё не получен';
    };
    await draw();
    ovTimer = setInterval(() => draw().catch(() => {}), 15000);
  };
  $('recent-box').onclick = (e) => openUser(e);

  // ---- пользователи ----
  let uFilter = 'all';
  let uPage = 0;
  let uTimer;
  loaders.users = async () => {
    const r = await api(`/api/admin/users?q=${encodeURIComponent($('u-q').value)}&filter=${uFilter}&page=${uPage}`);
    $('users-total').textContent = `${r.total} всего`;
    $('users-box').innerHTML = r.users.length ? r.users.map(userRow).join('') : '<div class="empty">Никого не нашли</div>';
    const pages = Math.ceil(r.total / 50);
    $('u-pager').innerHTML = pages > 1 ? Array.from({ length: pages }, (_, i) => `<button class="btn small ${i === uPage ? 'primary' : 'ghost'}" data-p="${i}">${i + 1}</button>`).join('') : '';
  };
  $('u-q').oninput = () => { clearTimeout(uTimer); uTimer = setTimeout(() => { uPage = 0; loaders.users(); }, 250); };
  $('u-filter').onclick = (e) => {
    const b = e.target.closest('.chip');
    if (!b) return;
    uFilter = b.dataset.f;
    uPage = 0;
    document.querySelectorAll('#u-filter .chip').forEach((c) => c.classList.toggle('active', c === b));
    loaders.users();
  };
  $('u-pager').onclick = (e) => { const b = e.target.closest('[data-p]'); if (b) { uPage = Number(b.dataset.p); loaders.users(); } };
  $('users-box').onclick = (e) => openUser(e);

  function openDrawer(title, html) {
    $('d-title').textContent = title;
    $('d-body').innerHTML = html;
    $('drawer').classList.remove('hidden');
    $('sheet-bg').classList.remove('hidden');
  }
  function closeDrawer() {
    $('drawer').classList.add('hidden');
    $('sheet-bg').classList.add('hidden');
  }
  $('d-close').onclick = closeDrawer;
  $('sheet-bg').onclick = closeDrawer;

  async function openUser(e) {
    const row = e.target.closest('[data-uid]');
    if (!row) return;
    const { user: u, log } = await api('/api/admin/users/' + row.dataset.uid);
    const planOpts = plans.map((p) => `<option value="${p.id}" ${p.id === u.plan ? 'selected' : ''}>${esc(p.name)}${p.maxProfiles ? ` (до ${p.maxProfiles} проф.)` : ' (без лимита)'}</option>`).join('');
    openDrawer(u.name || 'Пользователь', `
      <div class="panel">
        <div class="kv"><span>Telegram</span><b>${u.username ? '@' + esc(u.username) : '—'} · ${u.id}</b></div>
        <div class="kv"><span>Статус</span><b>${u.online ? 'онлайн' : ago(u.lastSeen)}</b></div>
        <div class="kv"><span>Тариф</span><b>${planPill(u)} ${u.planUntil ? 'до ' + fmtDate(u.planUntil) : u.active ? 'без срока' : ''}</b></div>
        <div class="kv"><span>Профилей</span><b>${u.profiles}</b></div>
        <div class="kv"><span>ПК</span><b>${u.paired ? esc(u.agentHost || 'подключён') + (u.agentOnline ? ' · в сети' : ' · не в сети') : 'не подключён'}</b></div>
        <div class="kv"><span>Регистрация</span><b>${fmtDate(u.createdAt)}${u.invite ? ' · ' + esc(u.invite) : ''}</b></div>
      </div>
      <form class="panel form-grid" id="d-plan">
        <h2>Выдать подписку</h2>
        <label>Тариф<select class="input" name="plan">${planOpts}</select></label>
        <label>Дней<input class="input" type="number" name="days" min="0" value="30" /><small>0 — без срока</small></label>
        <label class="check"><input type="checkbox" name="extend" ${u.active ? 'checked' : ''} /> Продлить к текущей дате (если тот же тариф)</label>
        <button class="btn primary" type="submit">Выдать</button>
      </form>
      <form class="panel form-grid one" id="d-msg">
        <h2>Сообщение от бота</h2>
        <label><textarea class="input" name="text" rows="3" placeholder="Например: подписка продлена 🎉"></textarea></label>
        <button class="btn ghost" type="submit">Отправить</button>
      </form>
      <form class="panel form-grid one" id="d-note">
        <h2>Заметка (видишь только ты)</h2>
        <label><textarea class="input" name="note" rows="2">${esc(u.note)}</textarea></label>
        <button class="btn ghost" type="submit">Сохранить заметку</button>
      </form>
      <div class="panel">
        <div class="row-actions" style="justify-content:flex-start;flex-wrap:wrap;margin:0">
          ${u.paired ? '<button class="btn ghost" id="d-unpair">Отвязать ПК</button>' : ''}
          ${u.admin ? '' : `<button class="btn ${u.banned ? 'primary' : 'danger'}" id="d-ban">${u.banned ? 'Разблокировать' : 'Заблокировать'}</button>`}
        </div>
      </div>
      ${log.length ? `<div class="panel"><h2>История</h2>${log.map((l) => `<div class="kv"><span>${esc(l.action)}</span><span class="muted">${fmtDate(Date.parse(l.at))}</span></div>`).join('')}</div>` : ''}`);
    const reload = () => { closeDrawer(); loaders[tab] && loaders[tab](); };
    $('d-plan').onsubmit = async (ev) => {
      ev.preventDefault();
      const f = ev.target.elements;
      try {
        await api(`/api/admin/users/${u.id}/plan`, { method: 'POST', body: { plan: f.plan.value, days: Number(f.days.value), mode: f.extend.checked ? 'extend' : 'set' } });
        toast('Подписка выдана, пользователь получил уведомление');
        reload();
      } catch (err) { toast(err.message); }
    };
    $('d-msg').onsubmit = async (ev) => {
      ev.preventDefault();
      try { await api(`/api/admin/users/${u.id}/message`, { method: 'POST', body: { text: ev.target.elements.text.value } }); toast('Отправлено'); ev.target.reset(); } catch (err) { toast(err.message); }
    };
    $('d-note').onsubmit = async (ev) => {
      ev.preventDefault();
      try { await api(`/api/admin/users/${u.id}/note`, { method: 'POST', body: { note: ev.target.elements.note.value } }); toast('Заметка сохранена'); } catch (err) { toast(err.message); }
    };
    if ($('d-unpair')) $('d-unpair').onclick = async () => {
      if (!(await confirmAsync('Отвязать ПК пользователя? Ему придётся подключить агента заново.'))) return;
      try { await api(`/api/admin/users/${u.id}/unpair`, { method: 'POST' }); toast('ПК отвязан'); reload(); } catch (err) { toast(err.message); }
    };
    if ($('d-ban')) $('d-ban').onclick = async () => {
      if (!u.banned && !(await confirmAsync(`Заблокировать ${u.name || u.id}? Он сразу потеряет доступ.`))) return;
      try { await api(`/api/admin/users/${u.id}/ban`, { method: 'POST', body: { banned: !u.banned } }); toast(u.banned ? 'Разблокирован' : 'Заблокирован'); reload(); } catch (err) { toast(err.message); }
    };
  }

  // ---- инвайты ----
  loaders.invites = async () => {
    const r = await api('/api/admin/invites');
    botUsername = r.botUsername || '';
    $('inv-free').textContent = `бесплатных мест: ${r.freeUsed} из ${r.freeSlots}`;
    $('inv-plan').innerHTML = plans.map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join('');
    $('inv-box').innerHTML = r.invites.length
      ? r.invites.map((i) => `<div class="urow">
          <div class="grow"><div class="t code">${esc(i.code)}</div>
            <div class="s">${esc((plans.find((p) => p.id === i.plan) || {}).name || i.plan)}, ${i.days ? i.days + ' дн' : 'без срока'}, использован ${i.uses}${i.maxUses ? ' из ' + i.maxUses : ''}${i.free ? '' : ', не бесплатный'}${i.note ? ' · ' + esc(i.note) : ''}</div></div>
          <div class="acts">
            ${i.disabled ? '<span class="pl off">выкл</span>' : ''}
            <button class="btn small ghost" data-copy="${esc(i.code)}">Ссылка</button>
            <button class="btn small ghost" data-toggle="${esc(i.code)}">${i.disabled ? 'Включить' : 'Выключить'}</button>
          </div></div>`).join('')
      : '<div class="empty">Кодов пока нет</div>';
  };
  $('inv-form').onsubmit = async (e) => {
    e.preventDefault();
    const f = e.target.elements;
    try {
      const r = await api('/api/admin/invites', { method: 'POST', body: { plan: f.plan.value, days: Number(f.days.value), maxUses: Number(f.maxUses.value), count: Number(f.count.value), code: f.code.value, note: f.note.value, free: f.free.checked } });
      toast(`Создано кодов: ${r.invites.length}`);
      if (r.invites.length > 1) {
        const text = r.invites.map((i) => link(i.code)).join('\n');
        try { await navigator.clipboard.writeText(text); toast(`Создано ${r.invites.length}, ссылки скопированы`); } catch (_) {}
      }
      f.code.value = '';
      loaders.invites();
    } catch (err) { toast(err.message); }
  };
  const link = (code) => (botUsername ? `https://t.me/${botUsername}?start=${code}` : code);
  $('inv-box').onclick = async (e) => {
    const c = e.target.closest('[data-copy]');
    if (c) {
      const l = link(c.dataset.copy);
      try { await navigator.clipboard.writeText(l); toast('Ссылка скопирована: ' + l, 3500); } catch (_) { prompt('Скопируй ссылку:', l); }
      return;
    }
    const t = e.target.closest('[data-toggle]');
    if (t) { await api(`/api/admin/invites/${encodeURIComponent(t.dataset.toggle)}/toggle`, { method: 'POST' }); loaders.invites(); }
  };

  // ---- тарифы ----
  function planEditor(p, i) {
    return `<div class="panel plan-edit form-grid" data-i="${i}">
      <div class="full"><b>${esc(p.name || 'Новый тариф')}</b><button type="button" class="btn small ghost" data-del="${i}">Удалить</button></div>
      <label>ID (латиницей)<input class="input" data-k="id" value="${esc(p.id)}" /></label>
      <label>Название<input class="input" data-k="name" value="${esc(p.name)}" /></label>
      <label>Лимит профилей<input class="input" type="number" min="0" data-k="maxProfiles" value="${p.maxProfiles}" /></label>
      <label>Период, дней<input class="input" type="number" min="0" data-k="periodDays" value="${p.periodDays}" /></label>
      <label>Цена, ⭐ Stars<input class="input" type="number" min="0" data-k="priceStars" value="${p.priceStars}" /></label>
      <label>Цена, $ (крипта)<input class="input" type="number" min="0" step="0.01" data-k="priceUsd" value="${p.priceUsd}" /></label>
      <label style="grid-column:span 2">Описание<input class="input" data-k="note" value="${esc(p.note)}" /></label>
      <label class="check"><input type="checkbox" data-k="public" ${p.public ? 'checked' : ''} /> Показывать на экране тарифов</label>
    </div>`;
  }
  function readPlans() {
    return [...document.querySelectorAll('#plans-edit [data-i]')].map((el) => {
      const o = {};
      el.querySelectorAll('[data-k]').forEach((inp) => (o[inp.dataset.k] = inp.type === 'checkbox' ? inp.checked : inp.value));
      return o;
    });
  }
  loaders.plans = async () => {
    plans = (await api('/api/admin/plans')).plans;
    $('plans-edit').innerHTML = plans.map(planEditor).join('');
  };
  $('plan-add').onclick = () => {
    const cur = readPlans();
    cur.push({ id: '', name: '', maxProfiles: 0, periodDays: 30, priceStars: 0, priceUsd: 0, public: true, note: '' });
    $('plans-edit').innerHTML = cur.map(planEditor).join('');
  };
  $('plans-edit').onclick = (e) => {
    const d = e.target.closest('[data-del]');
    if (!d) return;
    const cur = readPlans();
    cur.splice(Number(d.dataset.del), 1);
    $('plans-edit').innerHTML = cur.map(planEditor).join('');
  };
  $('plans-save').onclick = async () => {
    try {
      plans = (await api('/api/admin/plans', { method: 'PUT', body: { plans: readPlans() } })).plans;
      toast('Тарифы сохранены');
      loaders.plans();
    } catch (err) { toast(err.message, 4000); }
  };

  // ---- рассылка ----
  $('bc-form').onsubmit = async (e) => {
    e.preventDefault();
    const f = e.target.elements;
    if (!f.text.value.trim()) return toast('Напиши текст');
    const segName = f.segment.selectedOptions[0].text.toLowerCase();
    if (!(await confirmAsync(`Отправить сообщение: ${segName}?`))) return;
    try {
      const r = await api('/api/admin/broadcast', { method: 'POST', body: { text: f.text.value, segment: f.segment.value } });
      toast(`Отправляю ${r.queued} пользователям. Итог придёт тебе в бота.`, 4000);
      f.text.value = '';
    } catch (err) { toast(err.message); }
  };

  // ---- настройки ----
  loaders.settings = async () => {
    const s = (await api('/api/admin/settings')).settings;
    const f = $('set-form').elements;
    f.freeSlots.value = s.freeSlots;
    f.registrationOpen.checked = s.registrationOpen;
    f.adminContact.value = s.adminContact;
    api('/api/admin/stats').then((st) => ($('pub-url').textContent = st.publicUrl || 'Адрес ещё не получен')).catch(() => {});
  };
  $('set-form').onsubmit = async (e) => {
    e.preventDefault();
    const f = e.target.elements;
    try {
      await api('/api/admin/settings', { method: 'PUT', body: { freeSlots: Number(f.freeSlots.value), registrationOpen: f.registrationOpen.checked, adminContact: f.adminContact.value } });
      toast('Настройки сохранены');
    } catch (err) { toast(err.message); }
  };

  // ---- журнал ----
  const ACTIONS = { registered: 'Регистрация', agent_paired: 'Подключил ПК', agent_unpaired: 'ПК отвязан', plan_set: 'Выдан тариф', ban: 'Блокировка', unban: 'Разблокировка', invites_created: 'Созданы инвайты', plans_updated: 'Изменены тарифы', broadcast: 'Рассылка', admin_registered: 'Админ добавлен' };
  loaders.log = async () => {
    const { log } = await api('/api/admin/log');
    $('log-box').innerHTML = log.length
      ? log.map((l) => `<div class="urow"><div class="grow"><div class="t">${esc(ACTIONS[l.action] || l.action)}</div><div class="s">${esc(JSON.stringify(l.details || {}).replace(/[{}"]/g, '').replace(/,/g, ', '))}</div></div><div class="right s">${new Date(l.at).toLocaleString('ru-RU')}</div></div>`).join('')
      : '<div class="empty">Пока пусто</div>';
  };

  login().catch((e) => showLogin(e.message));
})();
