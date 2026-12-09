/**
 * Бот LazyBuyer (long polling, без сторонних библиотек).
 *  - кнопка меню «LazyBuyer» открывает мини-апп;
 *  - /start КОД — инвайт-ссылка вида t.me/<бот>?start=КОД (код подставится в мини-апп сам);
 *  - /admin — одноразовая ссылка во веб-админку (только для админов);
 *  - send() — уведомления и рассылки.
 */
const fs = require('fs');
const path = require('path');
const BTN_FILE = path.join(__dirname, '..', 'data', 'bot-buttons.json');

class Bot {
  constructor(token, hooks = {}) {
    this.token = token;
    // сообщения с кнопками мини-аппа: после смены адреса туннеля их надо перерисовать,
    // иначе старая кнопка ведёт на мёртвый адрес
    try { this.buttons = JSON.parse(fs.readFileSync(BTN_FILE, 'utf8')); } catch (_) { this.buttons = {}; }
    this.hooks = hooks;
    this.url = null;
    this.offset = 0;
    this.running = false;
    this.username = '';
  }

  async api(method, body = {}) {
    const r = await fetch(`https://api.telegram.org/bot${this.token}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const j = await r.json();
    if (!j.ok && method !== 'getUpdates') {
      const e = new Error(j.description || 'Telegram API error');
      e.code = j.error_code;
      throw e;
    }
    return j;
  }

  send(chatId, text, extra = {}) {
    return this.api('sendMessage', { chat_id: chatId, text, disable_web_page_preview: true, ...extra });
  }

  saveButtons() {
    try { fs.mkdirSync(path.dirname(BTN_FILE), { recursive: true }); fs.writeFileSync(BTN_FILE, JSON.stringify(this.buttons)); } catch (_) {}
  }

  // отправка сообщения с кнопкой мини-аппа + запоминаем его, чтобы обновлять адрес
  async sendApp(chatId, text, btnText, query = '') {
    const r = await this.send(chatId, text, { reply_markup: this.appButton(btnText, query) });
    const list = (this.buttons[chatId] = (this.buttons[chatId] || []).slice(-4));
    list.push({ m: r.result.message_id, t: btnText, q: query });
    this.saveButtons();
    return r;
  }

  async refreshButtons() {
    let n = 0;
    for (const [chatId, list] of Object.entries(this.buttons)) {
      const keep = [];
      for (const b of list) {
        try {
          await this.api('editMessageReplyMarkup', { chat_id: chatId, message_id: b.m, reply_markup: this.appButton(b.t, b.q) });
          keep.push(b); n++;
        } catch (e) {
          if (/not modified/i.test(e.message)) keep.push(b);
        }
        await sleep(60);
      }
      if (keep.length) this.buttons[chatId] = keep; else delete this.buttons[chatId];
    }
    this.saveButtons();
    if (n) console.log(`[bot] обновил адрес в ${n} старых кнопках`);
  }

  notifyAdmins(text) {
    for (const id of this.hooks.adminIds || []) this.send(id, text).catch(() => {});
  }

  async setUrl(url) {
    const changed = this.url !== url;
    this.url = url;
    if (changed) this.refreshButtons().catch((e) => console.error('[bot] refresh:', e.message));
    try {
      await this.api('setChatMenuButton', { menu_button: { type: 'web_app', text: 'LazyBuyer', web_app: { url } } });
      console.log('[bot] кнопка меню обновлена →', url);
    } catch (e) {
      console.error('[bot] setChatMenuButton:', e.message);
    }
  }

  async start() {
    const me = await this.api('getMe');
    this.username = me.result.username;
    console.log(`[bot] @${this.username} запущен`);
    await this.api('deleteWebhook', { drop_pending_updates: false });
    await this.api('setMyCommands', { commands: [{ command: 'start', description: 'Открыть LazyBuyer' }] }).catch(() => {});
    this.running = true;
    this.loop();
    return me.result;
  }

  async loop() {
    while (this.running) {
      try {
        const r = await this.api('getUpdates', { offset: this.offset, timeout: 30, allowed_updates: ['message'] });
        if (!r.ok) {
          await sleep(5000);
          continue;
        }
        for (const u of r.result) {
          this.offset = u.update_id + 1;
          this.handle(u).catch((e) => console.error('[bot]', e.message));
        }
      } catch (_) {
        await sleep(3000);
      }
    }
  }

  appButton(text, query = '') {
    return { inline_keyboard: [[{ text, web_app: { url: this.url + query } }]] };
  }

  async handle(u) {
    const msg = u.message;
    if (!msg || !msg.from || msg.chat.type !== 'private' || !msg.text) return;
    const id = msg.from.id;
    const [cmd, payload] = msg.text.trim().split(/\s+/);
    const h = this.hooks;

    if (cmd === '/admin') {
      if (!h.isAdmin || !h.isAdmin(id)) return this.send(id, 'Эта команда только для админа.');
      if (!this.url) return this.send(id, 'Сервер ещё поднимает адрес, попробуй через минуту.');
      const link = h.adminLink(id);
      return this.send(id, '🔐 Вход в админку LazyBuyer. Ссылка одноразовая и действует 10 минут — не пересылай её.', {
        reply_markup: { inline_keyboard: [[{ text: 'Открыть в браузере', url: link }], [{ text: 'Открыть в Telegram', web_app: { url: link } }]] },
      });
    }

    if (!this.url) return this.send(id, `Сервер ещё запускается, попробуй через минуту.\n\nТвой Telegram ID: ${id}`);

    if (cmd === '/start' && payload && /^[A-Za-z0-9-]{4,30}$/.test(payload) && !h.isRegistered(id)) {
      return this.sendApp(id, '🛋 LazyBuyer — твои антидетекты в телефоне: профили, Ads Manager, куки, прокси.\n\nКод приглашения уже подставлен, жми кнопку:', 'Активировать доступ', '?invite=' + encodeURIComponent(payload));
    }

    if (h.isRegistered(id) || (h.isAdmin && h.isAdmin(id))) {
      return this.sendApp(id, '🛋 LazyBuyer на связи. Открывай профили и проверяй рекламу прямо отсюда.', 'Открыть LazyBuyer');
    }
    return this.sendApp(
      id,
      `🛋 LazyBuyer — антидетекты (AdsPower, Dolphin, Octo и др.) у тебя в телефоне.\n\nДоступ сейчас по инвайт-коду. Есть код — открой приложение и введи его.\n\nТвой Telegram ID: ${id}`,
      'Ввести инвайт-код'
    );
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
module.exports = Bot;
