#!/bin/sh
# Asks for the bot token without showing it, checks it with Telegram and starts the container.
cd "$(dirname "$0")/.." || exit 1
printf 'Paste the bot token and press Enter (nothing will be shown): '
stty -echo; read -r token; stty echo; echo
token=$(printf %s "$token" | tr -d '[:space:]')
case "$token" in *[!A-Za-z0-9:_-]*|"") echo "That does not look like a token. Nothing was changed."; exit 1;; esac
# Given through standard input, so that the token does not show in the list of running programs.
if ! printf 'url = "https://api.telegram.org/bot%s/getMe"\n' "$token" | curl -sf -m 15 -K - >/dev/null; then
  echo "Telegram did not accept that token. Nothing was changed."; exit 1
fi
umask 077
{ grep -v '^TELEGRAM_BOT_TOKEN=' .env; printf 'TELEGRAM_BOT_TOKEN=%s\n' "$token"; } > .env.new && mv .env.new .env
docker compose -f vps/compose.yml up -d --build && echo "Done. The token is saved and the container is running."
