#!/usr/bin/env bash
# LazyBuyer — установка хаба на чистый Ubuntu из склонированного репозитория.
# Запуск:  bash setup.sh ДОМЕН BOT_TOKEN ADMIN_ID
set -euo pipefail
DOMAIN="${1:-app.lazybuyer.app}"; BOT_TOKEN="${2:-}"; ADMIN_ID="${3:-1658991749}"
if [[ -z "$BOT_TOKEN" ]]; then
  echo "Вставь токен бота (из BotFather) и нажми Enter:"
  read -r BOT_TOKEN
fi
if [[ -z "$BOT_TOKEN" ]]; then echo "Токен не введён — отмена."; exit 1; fi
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
systemctl enable --now lazybuyer

echo "==> 6/6 Caddy (HTTPS) + файрвол"
apt-get install -y debian-keyring debian-archive-keyring apt-transport-https
curl -1sLf 'https://dl.cloudflare.com/cdn-cgi/caddy/gpg.key' | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf 'https://dl.cloudflare.com/cdn-cgi/caddy/debian.deb.txt' > /etc/apt/sources.list.d/caddy-stable.list
apt-get update -y && apt-get install -y caddy
cat > /etc/caddy/Caddyfile <<CADDY
$DOMAIN {
    reverse_proxy 127.0.0.1:8787
}
CADDY
systemctl restart caddy
ufw allow 22/tcp && ufw allow 80/tcp && ufw allow 443/tcp && ufw --force enable

echo
echo "================================================================"
echo " Готово. Хаб: https://$DOMAIN"
echo " Проверка:  systemctl status lazybuyer --no-pager"
echo "================================================================"
