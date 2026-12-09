#!/usr/bin/env bash
# LazyBuyer — установка хаба на чистый Ubuntu из склонированного репозитория.
# Запуск:  bash setup.sh ДОМЕН BOT_TOKEN ADMIN_ID
set -euo pipefail
DOMAIN="${1:-app.lazybuyer.app}"; BOT_TOKEN="${2:-}"; ADMIN_ID="${3:-1658991749}"
# Токен не обязателен: если его нет, хаб поднимется в режиме настройки
# и попросит вставить токен через веб-форму на https://$DOMAIN
if [[ $EUID -ne 0 ]]; then echo "Запусти под root (sudo)"; exit 1; fi
SRC="$(cd "$(dirname "$0")" && pwd)"

echo "==> 1/6 Пакеты"
apt-get update -y
apt-get install -y curl ca-certificates gnupg ufw

echo "==> 2/6 Node.js 20 LTS"
if ! command -v node >/dev/null 2>&1 || [[ "$(node -v 2>/dev/null | cut -c2-3)" -lt 18 ]]; then
  curl -fsSL https://deb.nodesource.com/setup_20.x | bash -
  apt-get install -y nodejs
fi
node -v

echo "==> 3/6 Приложение в /opt/lazybuyer"
mkdir -p /opt/lazybuyer
cp -r "$SRC"/src "$SRC"/public "$SRC"/downloads "$SRC"/package.json "$SRC"/package-lock.json /opt/lazybuyer/
cd /opt/lazybuyer
npm install --omit=dev
mkdir -p data

echo "==> 4/6 Конфиг .env"
# Если токен не передали аргументом, но он уже есть в старом .env — сохраняем его,
# чтобы повторный запуск setup.sh не сбросил хаб в режим настройки.
if [[ -z "$BOT_TOKEN" && -f /opt/lazybuyer/.env ]]; then
  BOT_TOKEN="$(grep -E '^BOT_TOKEN=' /opt/lazybuyer/.env | head -n1 | cut -d= -f2- || true)"
fi
cat > /opt/lazybuyer/.env <<ENV
BOT_TOKEN=$BOT_TOKEN
ADMIN_IDS=$ADMIN_ID
HOST=127.0.0.1
PORT=8787
PUBLIC_URL=https://$DOMAIN
NO_TUNNEL=1
LOCAL_AGENT=0
ENV
chmod 600 /opt/lazybuyer/.env

echo "==> 5/6 Служба systemd"
cat > /etc/systemd/system/lazybuyer.service <<UNIT
[Unit]
Description=LazyBuyer Hub
After=network.target
[Service]
WorkingDirectory=/opt/lazybuyer
ExecStart=/usr/bin/node src/hub/server.js
Restart=always
RestartSec=5
Environment=NODE_ENV=production
[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable lazybuyer
systemctl restart lazybuyer

echo "==> 6/6 Caddy (HTTPS, прямая установка бинарником) + файрвол"
if ! command -v caddy >/dev/null 2>&1; then
  curl -fsSL "https://caddyserver.com/api/download?os=linux&arch=amd64" -o /usr/bin/caddy
  chmod +x /usr/bin/caddy
fi
getent group caddy >/dev/null || groupadd --system caddy
getent passwd caddy >/dev/null || useradd --system --gid caddy --home-dir /var/lib/caddy --create-home --shell /usr/sbin/nologin caddy
mkdir -p /etc/caddy /var/lib/caddy
chown -R caddy:caddy /var/lib/caddy
cat > /etc/caddy/Caddyfile <<CADDY
$DOMAIN {
    reverse_proxy 127.0.0.1:8787
}
CADDY
cat > /etc/systemd/system/caddy.service <<UNIT
[Unit]
Description=Caddy
After=network.target
[Service]
User=caddy
Group=caddy
Environment=HOME=/var/lib/caddy
ExecStart=/usr/bin/caddy run --config /etc/caddy/Caddyfile
ExecReload=/usr/bin/caddy reload --config /etc/caddy/Caddyfile --force
Restart=on-failure
AmbientCapabilities=CAP_NET_BIND_SERVICE
[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable --now caddy
systemctl restart caddy
ufw allow 22/tcp >/dev/null 2>&1 || true
ufw allow 80/tcp >/dev/null 2>&1 || true
ufw allow 443/tcp >/dev/null 2>&1 || true
ufw --force enable >/dev/null 2>&1 || true

echo
echo "================================================================"
echo " Готово. Хаб: https://$DOMAIN"
echo " Проверка:  systemctl status lazybuyer --no-pager"
echo "================================================================"
