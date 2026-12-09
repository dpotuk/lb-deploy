#!/usr/bin/env bash
# LazyBuyer — обновление уже установленного хаба до свежей версии из GitHub.
# Сохраняет .env (токен) и папку data (пользователи, профили). Запуск под root.
#   curl -fsSL https://raw.githubusercontent.com/dpotuk/lb-deploy/main/update.sh | sudo bash
set -euo pipefail
REPO="${LB_REPO:-https://github.com/dpotuk/lb-deploy}"
APP=/opt/lazybuyer
if [[ $EUID -ne 0 ]]; then echo "Запусти под root (sudo)"; exit 1; fi
if [[ ! -d "$APP" ]]; then echo "Хаб не установлен в $APP — сначала setup.sh"; exit 1; fi

echo "==> Качаю свежую версию"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
command -v git >/dev/null 2>&1 || { apt-get update -y && apt-get install -y git; }
git clone --depth 1 "$REPO" "$TMP/app"

echo "==> Обновляю код (.env и data не трогаю)"
cp -r "$TMP"/app/src "$TMP"/app/public "$TMP"/app/downloads "$TMP"/app/package.json "$TMP"/app/package-lock.json "$APP"/
cd "$APP"
npm install --omit=dev

echo "==> Перезапуск"
systemctl restart lazybuyer
sleep 2
systemctl is-active --quiet lazybuyer && echo "✅ Готово. Хаб обновлён и работает." || { echo "⚠️ Служба не поднялась:"; journalctl -u lazybuyer -n 20 --no-pager; exit 1; }
