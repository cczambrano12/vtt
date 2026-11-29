#!/usr/bin/env bash
# Runs a Cloudflare quick tunnel to the app and keeps APP_URL in step with it.
# Started by the com.vtt.tunnel launchd agent as `pnpm tunnel` (see `pnpm public`); not meant to
# be run by hand.
#
# A quick tunnel gets a new random https://<words>.trycloudflare.com address
# every time it starts. When cloudflared prints it, this script writes it to
# .env as APP_URL and restarts the app (com.vtt.app), so invite links, cookies
# and the CSP all use the current address.
#
# Written for the bash 3.2 that ships with macOS.
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
ENV_FILE="$ROOT/.env"
GUI="gui/$(id -u)"

env_value() { [ -f "$ENV_FILE" ] && sed -n "s/^$1=//p" "$ENV_FILE" | tail -n 1 || true; }
PORT="$(env_value PORT)"; PORT="${PORT:-3000}"

set_app_url() {
  # Only a production .env belongs to the public table; never touch a dev one.
  [ "$(env_value NODE_ENV)" = "production" ] || { echo "tunnel: .env is not production; APP_URL left alone"; return; }
  [ "$(env_value APP_URL)" = "$1" ] && return
  local tmp
  tmp="$(mktemp)"
  awk -v url="$1" '
    /^APP_URL=/ { if (!done) print "APP_URL=" url; done = 1; next }
    { print }
    END { if (!done) print "APP_URL=" url }
  ' "$ENV_FILE" >"$tmp"
  cat "$tmp" >"$ENV_FILE" && rm -f "$tmp"
  chmod 600 "$ENV_FILE"
  echo "tunnel: APP_URL=$1; restarting the app"
  launchctl kickstart -k "$GUI/com.vtt.app" || echo "tunnel: could not restart com.vtt.app"
}

echo "tunnel: starting $(date '+%Y-%m-%d %H:%M:%S') for http://127.0.0.1:$PORT"
cloudflared tunnel --no-autoupdate --url "http://127.0.0.1:$PORT" 2>&1 | while IFS= read -r line; do
  printf '%s\n' "$line"
  # The tunnel's own address, not api.trycloudflare.com (which shows up in error messages).
  url="$(printf '%s' "$line" | grep -oE 'https://[a-z0-9-]+\.trycloudflare\.com' | grep -v '^https://api\.' | head -n 1)"
  [ -n "$url" ] && set_app_url "$url"
done
