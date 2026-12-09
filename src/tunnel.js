const { spawn } = require('child_process');

/**
 * Поднимает бесплатный Cloudflare Quick Tunnel (https://*.trycloudflare.com) на локальный порт.
 * Возвращает публичный URL. Адрес меняется при каждом перезапуске — сервер сам обновит кнопку бота.
 */
/** cloudflared мог только что установиться, и PATH ещё старый — ищем в стандартных папках */
function findCloudflared(p) {
  if (p && p !== 'cloudflared') return p;
  if (process.platform === 'win32') {
    const fs = require('fs');
    const cands = [
      'C:\\Program Files (x86)\\cloudflared\\cloudflared.exe',
      'C:\\Program Files\\cloudflared\\cloudflared.exe',
      (process.env.LOCALAPPDATA || '') + '\\Microsoft\\WinGet\\Links\\cloudflared.exe',
    ];
    for (const c of cands) if (fs.existsSync(c)) return c;
  }
  return 'cloudflared';
}

function startQuickTunnel(cloudflaredPath, port, onUrlChange) {
  cloudflaredPath = findCloudflared(cloudflaredPath);
  return new Promise((resolve, reject) => {
    let resolved = false;
    let child;
    try {
      child = spawn(cloudflaredPath, ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${port}`], {
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
    } catch (e) {
      return reject(e);
    }
    const onData = (buf) => {
      const s = buf.toString();
      const m = s.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/i);
      if (m) {
        if (!resolved) {
          resolved = true;
          resolve({ url: m[0], child });
        } else if (onUrlChange) onUrlChange(m[0]);
      }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('error', (e) => {
      if (!resolved) {
        resolved = true;
        reject(new Error(`Не удалось запустить cloudflared (${e.message}). Установи: winget install --id Cloudflare.cloudflared`));
      }
    });
    child.on('exit', (code) => {
      if (!resolved) {
        resolved = true;
        reject(new Error(`cloudflared завершился с кодом ${code}`));
      } else console.error(`[tunnel] cloudflared завершился (код ${code}). Перезапусти сервер.`);
    });
    setTimeout(() => {
      if (!resolved) {
        resolved = true;
        child.kill();
        reject(new Error('cloudflared не выдал адрес за 60 сек'));
      }
    }, 60000);
    const kill = () => {
      try {
        child.kill();
      } catch (_) {}
    };
    process.on('exit', kill);
    process.on('SIGINT', () => {
      kill();
      process.exit(0);
    });
  });
}

module.exports = { startQuickTunnel };
