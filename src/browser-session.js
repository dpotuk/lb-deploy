const CDP = require('./cdp');

const KEYS = {
  Enter: { key: 'Enter', code: 'Enter', keyCode: 13, text: '\r' },
  Backspace: { key: 'Backspace', code: 'Backspace', keyCode: 8 },
  Tab: { key: 'Tab', code: 'Tab', keyCode: 9 },
  Escape: { key: 'Escape', code: 'Escape', keyCode: 27 },
  Delete: { key: 'Delete', code: 'Delete', keyCode: 46 },
  ArrowLeft: { key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37 },
  ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', keyCode: 38 },
  ArrowRight: { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39 },
  ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40 },
  SelectAll: { key: 'a', code: 'KeyA', keyCode: 65, modifiers: process.platform === 'darwin' ? 4 : 2 },
};

// Служебные/стартовые страницы антидетектов — на них не переключаемся, если есть «рабочие» вкладки
const JUNK = /^(about:blank|chrome:\/\/|edge:\/\/|chrome-search:)|start\.adspower|adspower\.(net|com)\/(start|browser)|anty|dolphin-anty|octobrowser\.net|undetectable\.io|browser\.vision|bitbrowser|localhost:\d+\/?$|127\.0\.0\.1:\d+\/?$/i;
const isJunk = (t) => !t || !t.url || JUNK.test(t.url);
const score = (t) => (isJunk(t) ? 0 : /facebook\.com|fb\.com|meta\.com/i.test(t.url) ? (/adsmanager|business\./i.test(t.url) ? 3 : 2) : 1);

const isUserTab = (t) =>
  t.type === 'page' && !/^(chrome-extension|devtools|chrome-untrusted):/.test(t.url || '');

/**
 * Одно подключение к браузеру профиля AdsPower.
 * К нему подключается «зритель» (WebSocket от мини-аппа): получает кадры экрана и шлёт ввод.
 * Мы НЕ меняем размер окна/viewport — чтобы не трогать отпечаток профиля.
 */
class BrowserSession {
  constructor(profileId, wsEndpoint, onDead) {
    this.profileId = profileId;
    this.wsEndpoint = wsEndpoint;
    this.onDead = onDead;
    this.tabs = new Map(); // targetId -> {targetId, title, url}
    this.viewer = null; // { send(obj), sendFrame(meta, b64) }
    this.targetId = null;
    this.sid = null; // CDP sessionId текущей вкладки
    this.meta = null; // метаданные последнего кадра
    this.frameInFlight = false;
    this.quality = 60;
    this.maxWidth = 1280;
  }

  async connect() {
    this.cdp = new CDP(this.wsEndpoint);
    await this.cdp.connect();
    this.cdp.on('close', () => {
      this._notify({ t: 'closed' });
      this.onDead && this.onDead(this);
    });
    this.cdp.on('event', (m, p, sid) => this._onEvent(m, p, sid));
    await this.cdp.send('Target.setDiscoverTargets', { discover: true });
    const { targetInfos } = await this.cdp.send('Target.getTargets');
    for (const t of targetInfos) if (isUserTab(t)) this.tabs.set(t.targetId, pick(t));
    // Первые ~25 сек браузер восстанавливает вкладки прошлой сессии — подхватываем лучшую
    this.restoreUntil = Date.now() + 25000;
    this.userActed = false;
    return this;
  }

  get alive() {
    return this.cdp && !this.cdp.closed;
  }

  _onEvent(method, p, sid) {
    switch (method) {
      case 'Target.targetCreated':
      case 'Target.targetInfoChanged': {
        const t = p.targetInfo;
        if (isUserTab(t)) {
          const isNew = !this.tabs.has(t.targetId);
          this.tabs.set(t.targetId, pick(t));
          this._sendTabs();
          // Сайт открыл новую вкладку (target=_blank) — переключаемся на неё
          if (isNew && method === 'Target.targetCreated' && t.openerId && t.openerId === this.targetId) {
            setTimeout(() => this.attach(t.targetId).catch(() => {}), 300);
          } else if (this.viewer && !this.userActed && Date.now() < this.restoreUntil && t.targetId !== this.targetId) {
            // восстановилась вкладка лучше текущей (например, Ads Manager вместо стартовой страницы)
            const cur = this.tabs.get(this.targetId);
            if (score(pick(t)) > score(cur)) {
              clearTimeout(this.switchTimer);
              this.switchTimer = setTimeout(() => this.attach(this.bestTab()).catch(() => {}), 600);
            }
          }
        } else if (this.tabs.delete(t.targetId)) this._sendTabs();
        break;
      }
      case 'Target.targetDestroyed': {
        this.tabs.delete(p.targetId);
        if (p.targetId === this.targetId) {
          this.targetId = null;
          this.sid = null;
          const next = [...this.tabs.keys()].pop();
          if (next && this.viewer) this.attach(next).catch(() => {});
        }
        this._sendTabs();
        break;
      }
      case 'Target.detachedFromTarget':
        if (p.sessionId === this.sid) this.sid = null;
        break;
      case 'Page.screencastFrame': {
        if (sid !== this.sid) return;
        this.cdp.send('Page.screencastFrameAck', { sessionId: p.sessionId }, sid).catch(() => {});
        this.meta = p.metadata;
        if (!this.viewer || this.frameInFlight) return; // клиент ещё не отрисовал прошлый кадр — пропускаем
        this.frameInFlight = true;
        this.viewer.sendFrame(
          { w: p.metadata.deviceWidth, h: p.metadata.deviceHeight, top: p.metadata.offsetTop || 0 },
          p.data
        );
        break;
      }
      case 'Page.loadEventFired':
      case 'Page.navigatedWithinDocument':
      case 'Page.frameNavigated':
        if (sid === this.sid) this.refreshTabInfo();
        break;
      case 'Page.javascriptDialogOpening':
        if (sid === this.sid) this._notify({ t: 'dialog', kind: p.type, message: p.message, defaultPrompt: p.defaultPrompt });
        break;
      case 'Page.fileChooserOpened':
        if (sid === this.sid) this._notify({ t: 'toast', text: 'Сайт просит выбрать файл — загрузка файлов пока делается на ПК' });
        break;
    }
  }

  _notify(obj) {
    if (this.viewer) this.viewer.send(obj);
  }

  _sendTabs() {
    this._notify({ t: 'tabs', tabs: [...this.tabs.values()], current: this.targetId });
  }

  /** Обновить заголовок/адрес текущей вкладки (не все сборки Chrome шлют targetInfoChanged на смену title) */
  async refreshTabInfo() {
    if (!this.targetId) return;
    try {
      const { targetInfo } = await this.cdp.send('Target.getTargetInfo', { targetId: this.targetId });
      const old = this.tabs.get(targetInfo.targetId);
      if (!old || old.title !== targetInfo.title || old.url !== targetInfo.url) {
        this.tabs.set(targetInfo.targetId, pick(targetInfo));
        this._sendTabs();
      }
    } catch (_) {}
  }

  setViewer(viewer, opts = {}) {
    clearInterval(this.infoTimer);
    this.infoTimer = setInterval(() => this.viewer && this.refreshTabInfo(), 2000);
    if (this.viewer && this.viewer !== viewer) this.viewer.send({ t: 'replaced' });
    this.viewer = viewer;
    this.frameInFlight = false;
    if (opts.maxWidth) this.maxWidth = Math.max(480, Math.min(2560, opts.maxWidth | 0));
    if (opts.quality) this.quality = Math.max(20, Math.min(90, opts.quality | 0));
  }

  async dropViewer(viewer) {
    if (this.viewer !== viewer) return;
    this.viewer = null;
    if (this.sid) await this.cdp.send('Page.stopScreencast', {}, this.sid).catch(() => {});
  }

  /** Самая «рабочая» вкладка: Ads Manager/BM > Facebook > любой сайт > стартовые страницы */
  bestTab() {
    let best = null;
    let bestScore = -1;
    for (const t of this.tabs.values()) {
      const sc = score(t);
      if (sc >= bestScore) {
        best = t;
        bestScore = sc;
      }
    }
    return best && best.targetId;
  }

  async attach(targetId) {
    if (!targetId) {
      targetId = this.targetId && this.tabs.has(this.targetId) && (this.userActed || score(this.tabs.get(this.targetId)) > 0)
        ? this.targetId
        : this.bestTab();
    }
    if (!targetId) {
      const r = await this.cdp.send('Target.createTarget', { url: 'about:blank' });
      targetId = r.targetId;
    }
    // Остановить трансляцию старой вкладки
    if (this.sid && this.targetId !== targetId) {
      await this.cdp.send('Page.stopScreencast', {}, this.sid).catch(() => {});
    }
    let sid = this.targetId === targetId ? this.sid : null;
    if (!sid) {
      const r = await this.cdp.send('Target.attachToTarget', { targetId, flatten: true });
      sid = r.sessionId;
    }
    this.targetId = targetId;
    this.sid = sid;
    this.frameInFlight = false;
    await this.cdp.send('Target.activateTarget', { targetId }).catch(() => {});
    await this.cdp.send('Page.enable', {}, sid).catch(() => {});
    // Чтобы страница рендерилась, даже если окно на ПК не в фокусе
    await this.cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true }, sid).catch(() => {});
    await this.cdp.send('Page.setInterceptFileChooserDialog', { enabled: false }, sid).catch(() => {});
    await this.startScreencast();
    this._sendTabs();
  }

  async startScreencast() {
    if (!this.sid) return;
    await this.cdp.send('Page.stopScreencast', {}, this.sid).catch(() => {});
    await this.cdp.send(
      'Page.startScreencast',
      { format: 'jpeg', quality: this.quality, maxWidth: this.maxWidth, maxHeight: this.maxWidth * 2, everyNthFrame: 1 },
      this.sid
    );
  }

  frameAck() {
    this.frameInFlight = false;
  }

  async setQuality(q) {
    this.quality = Math.max(20, Math.min(90, q | 0));
    await this.startScreencast();
  }

  _xy(nx, ny) {
    const m = this.meta || { deviceWidth: 1280, deviceHeight: 800 };
    return { x: clamp(nx, 0, 1) * m.deviceWidth, y: clamp(ny, 0, 1) * m.deviceHeight };
  }

  async _ensure() {
    if (!this.sid) await this.attach();
  }

  async tap(nx, ny, { button = 'left', clickCount = 1 } = {}) {
    this.userActed = true;
    await this._ensure();
    const { x, y } = this._xy(nx, ny);
    const s = this.sid;
    await this.cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y }, s);
    await this.cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button, clickCount, buttons: 1 }, s);
    await this.cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button, clickCount, buttons: 0 }, s);
  }

  async hover(nx, ny) {
    await this._ensure();
    const { x, y } = this._xy(nx, ny);
    await this.cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y }, this.sid);
  }

  async wheel(nx, ny, dx, dy) {
    await this._ensure();
    const { x, y } = this._xy(nx, ny);
    await this.cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: dx || 0, deltaY: dy || 0 }, this.sid);
  }

  async text(str) {
    this.userActed = true;
    await this._ensure();
    if (str) await this.cdp.send('Input.insertText', { text: String(str) }, this.sid);
  }

  async key(name) {
    await this._ensure();
    const k = KEYS[name];
    if (!k) return;
    const base = {
      key: k.key,
      code: k.code,
      windowsVirtualKeyCode: k.keyCode,
      nativeVirtualKeyCode: k.keyCode,
      modifiers: k.modifiers || 0,
    };
    await this.cdp.send('Input.dispatchKeyEvent', { type: k.text ? 'keyDown' : 'rawKeyDown', text: k.text, ...base }, this.sid);
    await this.cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base }, this.sid);
  }

  async navigate(url) {
    this.userActed = true;
    await this._ensure();
    url = String(url || '').trim();
    if (!url) return;
    if (!/^[a-z][a-z0-9+.-]*:/i.test(url)) {
      url = /\s/.test(url) || !/\./.test(url) ? 'https://www.google.com/search?q=' + encodeURIComponent(url) : 'https://' + url;
    }
    await this.cdp.send('Page.navigate', { url }, this.sid);
  }

  async history(delta) {
    await this._ensure();
    const h = await this.cdp.send('Page.getNavigationHistory', {}, this.sid);
    const e = h.entries[h.currentIndex + delta];
    if (e) await this.cdp.send('Page.navigateToHistoryEntry', { entryId: e.id }, this.sid);
  }

  async reload() {
    await this._ensure();
    await this.cdp.send('Page.reload', {}, this.sid);
  }

  async dialog(accept, promptText) {
    if (!this.sid) return;
    await this.cdp.send('Page.handleJavaScriptDialog', { accept: !!accept, promptText }, this.sid).catch(() => {});
  }

  async newTab(url) {
    const r = await this.cdp.send('Target.createTarget', { url: url || 'about:blank' });
    await this.attach(r.targetId);
  }

  async closeTab(targetId) {
    if (this.tabs.size <= 1) throw new Error('Нельзя закрыть последнюю вкладку');
    await this.cdp.send('Target.closeTarget', { targetId: targetId || this.targetId });
  }

  /** Сузить реальное окно браузера на ПК под пропорции телефона (сайт сам перестроится крупнее) */
  async fitWindow(aspect) {
    await this._ensure();
    const { windowId, bounds } = await this.cdp.send('Browser.getWindowForTarget', { targetId: this.targetId });
    if (!this.savedBounds) this.savedBounds = { windowId, bounds: { ...bounds } };
    if (bounds.windowState && bounds.windowState !== 'normal') {
      await this.cdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'normal' } });
    }
    const width = 560;
    const height = Math.max(700, Math.min(1400, Math.round(width * (Number(aspect) || 1.8)) + 90));
    await this.cdp.send('Browser.setWindowBounds', { windowId, bounds: { width, height } });
  }

  /** Вернуть окну размер до «подгонки». true — если было что возвращать */
  async restoreWindow() {
    if (!this.savedBounds) return false;
    const { bounds } = this.savedBounds;
    // окно могло смениться (вкладка в другом окне) — берём актуальное
    let windowId = this.savedBounds.windowId;
    try {
      windowId = (await this.cdp.send('Browser.getWindowForTarget', { targetId: this.targetId })).windowId;
    } catch (_) {}
    const { left, top, width, height } = bounds;
    // сначала размер и позиция в обычном состоянии, потом (если было) — развернуть
    await this.cdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'normal' } }).catch(() => {});
    await this.cdp.send('Browser.setWindowBounds', { windowId, bounds: { left, top, width, height } });
    if (bounds.windowState && bounds.windowState !== 'normal') {
      await this.cdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState: bounds.windowState } });
    }
    this.savedBounds = null;
    return true;
  }

  close() {
    clearInterval(this.infoTimer);
    if (this.cdp) this.cdp.close();
  }
}

function pick(t) {
  return { targetId: t.targetId, title: t.title || '', url: t.url || '' };
}
function clamp(v, a, b) {
  v = Number(v);
  if (!Number.isFinite(v)) return a;
  return Math.max(a, Math.min(b, v));
}

module.exports = BrowserSession;
