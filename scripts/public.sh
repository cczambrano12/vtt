#!/usr/bin/env bash
# Puts the table on the internet behind Caddy (docs/05-hosting-runbook.md, automated).
#
#   pnpm public [--host mygame.duckdns.org] [--duckdns-token TOKEN] [--yes] [--skip-build]
#   pnpm public status     what is running, and whether the public URL answers
#   pnpm public stop       stops the app, Caddy, coturn and the agents (keeps every file)
#
# What `pnpm public` does, every step safe to re-run:
#   1. checks macOS, Homebrew, Node 24+ and pnpm; installs Caddy and coturn if missing
#   2. pnpm install + pnpm build
#   3. writes a production .env for the host (a dev .env is kept as .env.dev)
#   4. stores the DuckDNS token and points the name at this network's public IP
#   5. renders deploy/generated/* (pnpm setup-host) and installs them:
#      Caddyfile + turnserver.conf into Homebrew, launchd agents into ~/Library/LaunchAgents
#   6. starts Caddy, coturn and the app; waits for the app and the HTTPS certificate
#   7. runs pnpm preflight
# The router's port forwarding is the one step it cannot do: it prints what to forward.
#
# Written for the bash 3.2 that ships with macOS.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
ENV_FILE="$ROOT/.env"
GEN="$ROOT/deploy/generated"
AGENTS_DIR="$HOME/Library/LaunchAgents"
GUI="gui/$(id -u)"

bold=$'\033[1m'; green=$'\033[32m'; yellow=$'\033[33m'; red=$'\033[31m'; reset=$'\033[0m'
step() { printf '\n%s==> %s%s\n' "$bold" "$*" "$reset"; }
ok() { printf '  %s✓%s %s\n' "$green" "$reset" "$*"; }
warn() { printf '  %s!%s %s\n' "$yellow" "$reset" "$*"; }
die() { printf '%s✗ %s%s\n' "$red" "$*" "$reset" >&2; exit 1; }

COMMAND="up"
HOST_NAME=""
DUCK_TOKEN="${DUCKDNS_TOKEN:-}"
ASSUME_YES=0
SKIP_BUILD=0

while [ $# -gt 0 ]; do
  case "$1" in
    up | status | stop) COMMAND="$1" ;;
    --host) HOST_NAME="${2:-}"; shift ;;
    --duckdns-token) DUCK_TOKEN="${2:-}"; shift ;;
    --yes | -y) ASSUME_YES=1 ;;
    --skip-build) SKIP_BUILD=1 ;;
    -h | --help) sed -n '2,19p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) die "Unknown option: $1 (see --help)" ;;
  esac
  shift
done

interactive() { [ "$ASSUME_YES" -eq 0 ] && [ -t 0 ]; }
env_value() { [ -f "$ENV_FILE" ] && sed -n "s/^$1=//p" "$ENV_FILE" | tail -n 1 || true; }
host_of() { printf '%s' "$1" | sed -E 's#^[a-z]+://##; s#[/:].*$##'; }
agent_loaded() { launchctl print "$GUI/$1" >/dev/null 2>&1; }
listener_on() { lsof -nP -iTCP:"$1" -sTCP:LISTEN 2>/dev/null | awk 'NR > 1 { print $1 }' | sort -u | tr '\n' ' '; }
app_healthy() { curl -fsS --max-time 3 "http://127.0.0.1:${PORT:-3000}/api/health" >/dev/null 2>&1; }

# Waits up to $1 seconds for the command in the remaining arguments to succeed.
wait_for() {
  local seconds="$1"; shift
  local waited=0
  until "$@"; do
    [ "$waited" -ge "$seconds" ] && return 1
    sleep 2
    waited=$((waited + 2))
  done
}

[ "$(uname)" = "Darwin" ] || die "This script sets up a Mac (Homebrew + launchd). See docs/05-hosting-runbook.md."
command -v brew >/dev/null || die "Homebrew is required: https://brew.sh"
BREW_PREFIX="$(brew --prefix)"
PORT="$(env_value PORT)"; PORT="${PORT:-3000}"

# ─── status ────────────────────────────────────────────────────────────────
if [ "$COMMAND" = "status" ]; then
  app_url="$(env_value APP_URL)"
  step "VTT hosting status (${app_url:-no .env})"
  brew services list | awk 'NR == 1 || $1 == "caddy" || $1 == "coturn"'
  for agent in com.vtt.app com.vtt.backup com.vtt.duckdns; do
    if agent_loaded "$agent"; then ok "$agent loaded"; else warn "$agent not loaded"; fi
  done
  if app_healthy; then ok "app answers on 127.0.0.1:$PORT"; else warn "app is not answering on 127.0.0.1:$PORT"; fi
  case "$app_url" in
    https://*)
      if curl -fsS --max-time 8 "$app_url/api/health" >/dev/null 2>&1; then
        ok "$app_url answers"
      else
        warn "$app_url does not answer from here (your router may not loop back; try from mobile data)"
      fi ;;
  esac
  exit 0
fi

# ─── stop ──────────────────────────────────────────────────────────────────
if [ "$COMMAND" = "stop" ]; then
  step "Stopping the public table"
  for agent in com.vtt.app com.vtt.duckdns com.vtt.backup; do
    if agent_loaded "$agent"; then launchctl bootout "$GUI/$agent" && ok "stopped $agent"; fi
  done
  brew services stop caddy >/dev/null 2>&1 && ok "stopped Caddy" || true
  brew services stop coturn >/dev/null 2>&1 && ok "stopped coturn" || true
  echo "  Files are untouched; \`pnpm public\` brings everything back."
  exit 0
fi

# ─── up ────────────────────────────────────────────────────────────────────
step "1/7 Checking tools"
command -v node >/dev/null || die "Node 24+ is required (brew install node@24)."
node_major="$(node -p 'process.versions.node.split(".")[0]')"
[ "$node_major" -ge 24 ] || die "Node $node_major found; 24+ is required (brew install node@24)."
command -v pnpm >/dev/null || die "pnpm is required (corepack enable, or brew install pnpm)."
ok "node $(node -v), pnpm $(pnpm -v)"
for formula in caddy coturn; do
  if brew list --formula "$formula" >/dev/null 2>&1; then
    ok "$formula installed"
  else
    echo "  installing $formula…"
    brew install "$formula"
  fi
done

step "2/7 Installing and building"
if [ "$SKIP_BUILD" -eq 1 ]; then
  ok "skipped (--skip-build)"
else
  pnpm install --frozen-lockfile
  pnpm build
fi

step "3/7 Production settings (.env)"
current_url="$(env_value APP_URL)"
current_host="$(host_of "$current_url")"
if [ -z "$HOST_NAME" ]; then
  case "$current_url" in
    https://*) HOST_NAME="$current_host" ;;
  esac
fi
if [ -z "$HOST_NAME" ]; then
  interactive || die "Pass --host, e.g. --host mygame.duckdns.org"
  echo "  The public name players will open, e.g. mygame.duckdns.org (create one free at duckdns.org)."
  read -r -p "  Host name: " HOST_NAME
fi
HOST_NAME="$(printf '%s' "$HOST_NAME" | tr 'A-Z' 'a-z')"
HOST_NAME="$(host_of "$HOST_NAME")"
printf '%s' "$HOST_NAME" | grep -Eq '^[a-z0-9.-]+\.[a-z]{2,}$' || die "\"$HOST_NAME\" does not look like a host name."

if [ "$current_url" = "https://$HOST_NAME" ] && [ "$(env_value NODE_ENV)" = "production" ]; then
  ok ".env already set up for https://$HOST_NAME (secrets kept)"
else
  if [ -f "$ENV_FILE" ]; then
    case "$current_url" in
      https://*)
        # A different public name: replacing .env rotates the secrets, which signs everyone out.
        if interactive; then
          read -r -p "  .env is set up for $current_url. Switch to https://$HOST_NAME (signs everyone out)? [y/N] " answer
          case "$answer" in y | Y | yes) ;; *) die "Kept .env as it is." ;; esac
        fi
        backup="$ENV_FILE.$(date +%Y%m%d-%H%M%S).bak" ;;
      *) backup="$ENV_FILE.dev" ;;
    esac
    cp -p "$ENV_FILE" "$backup"
    ok "kept the previous .env as $(basename "$backup")"
  fi
  pnpm -s setup-host --init --host "$HOST_NAME" --force >/dev/null
  ok "wrote .env for https://$HOST_NAME with fresh secrets (mode 600)"
fi

step "4/7 DNS"
DUCK_DOMAIN=""
case "$HOST_NAME" in *.duckdns.org) DUCK_DOMAIN="${HOST_NAME%.duckdns.org}" ;; esac
if [ -n "$DUCK_DOMAIN" ]; then
  [ -n "$DUCK_TOKEN" ] || DUCK_TOKEN="$(env_value DUCKDNS_TOKEN)"
  if [ -z "$DUCK_TOKEN" ] && interactive; then
    read -r -s -p "  DuckDNS token (from duckdns.org, input hidden): " DUCK_TOKEN
    echo
  fi
  if [ -n "$DUCK_TOKEN" ]; then
    # Store it for the updater agent, replacing any earlier or commented-out line.
    tmp="$(mktemp)"
    awk -v token="$DUCK_TOKEN" '
      /^#? *DUCKDNS_TOKEN=/ { if (!done) print "DUCKDNS_TOKEN=" token; done = 1; next }
      { print }
      END { if (!done) print "DUCKDNS_TOKEN=" token }
    ' "$ENV_FILE" >"$tmp"
    cat "$tmp" >"$ENV_FILE" && rm -f "$tmp"
    chmod 600 "$ENV_FILE"
    reply="$(curl -fsS --max-time 15 "https://www.duckdns.org/update?domains=$DUCK_DOMAIN&token=$DUCK_TOKEN&ip=" || true)"
    [ "$reply" = "OK" ] || die "DuckDNS refused the update (got \"$reply\"). Check the token and the subdomain."
    ok "DuckDNS now points $HOST_NAME at this network"
  else
    warn "no DuckDNS token: the name will not follow your IP when it changes"
  fi
else
  warn "$HOST_NAME is not a DuckDNS name: keep its A record pointed at your public IP yourself"
fi

public_ip="$(dig +short -4 myip.opendns.com @resolver1.opendns.com 2>/dev/null | tail -n 1 || true)"
resolves() { [ -n "$(dig +short -4 "$HOST_NAME" @1.1.1.1 2>/dev/null | tail -n 1)" ]; }
if wait_for 60 resolves; then
  dns_ip="$(dig +short -4 "$HOST_NAME" @1.1.1.1 | tail -n 1)"
  if [ -n "$public_ip" ] && [ "$dns_ip" != "$public_ip" ]; then
    warn "$HOST_NAME resolves to $dns_ip but this network is $public_ip (DNS can take a few minutes)"
  else
    ok "$HOST_NAME resolves to $dns_ip"
  fi
else
  warn "$HOST_NAME does not resolve yet; Caddy keeps retrying the certificate once it does"
fi

step "5/7 Rendering and installing the configuration"
pnpm -s setup-host >/dev/null
ok "rendered deploy/generated/ (pnpm setup-host)"

install_file() { # source target: copies, keeping a backup of a different file that was there
  if [ -f "$2" ] && ! cmp -s "$1" "$2"; then
    cp -p "$2" "$2.$(date +%Y%m%d-%H%M%S).bak"
    warn "kept the previous $(basename "$2") as $(basename "$2").*.bak"
  fi
  cp "$1" "$2"
}

mkdir -p "$BREW_PREFIX/var/log/caddy"
if ! validation="$(caddy validate --config "$GEN/Caddyfile" --adapter caddyfile 2>&1)"; then
  printf '%s\n' "$validation" | tail -n 5
  die "The generated Caddyfile does not validate."
fi
install_file "$GEN/Caddyfile" "$BREW_PREFIX/etc/Caddyfile"
ok "Caddyfile → $BREW_PREFIX/etc/Caddyfile"
install_file "$GEN/turnserver.conf" "$BREW_PREFIX/etc/turnserver.conf"
chmod 600 "$BREW_PREFIX/etc/turnserver.conf"
ok "turnserver.conf → $BREW_PREFIX/etc/turnserver.conf"
mkdir -p "$AGENTS_DIR"
for plist in "$GEN"/com.vtt.*.plist; do
  cp "$plist" "$AGENTS_DIR/"
  ok "$(basename "$plist") → ~/Library/LaunchAgents"
done

step "6/7 Starting Caddy, coturn and the app"
for port in 80 443; do
  holder="$(listener_on "$port")"
  case "$holder" in "" | *caddy*) ;; *) die "Port $port is taken by: $holder. Stop it, then run again." ;; esac
done
brew services restart caddy >/dev/null
ok "Caddy (re)started"

# A dev server on the app's port would make the agent crash-loop.
holder="$(listener_on "$PORT")"
if [ -n "$holder" ] && ! agent_loaded com.vtt.app; then
  die "Port $PORT is in use by: $holder (a dev server?). Stop it, then run again."
fi
for plist in "$AGENTS_DIR"/com.vtt.*.plist; do
  [ -f "$GEN/$(basename "$plist")" ] || continue
  label="$(basename "$plist" .plist)"
  agent_loaded "$label" && launchctl bootout "$GUI/$label" 2>/dev/null || true
  launchctl bootstrap "$GUI" "$plist"
  ok "$label loaded"
done
if wait_for 90 app_healthy; then
  ok "app answers on 127.0.0.1:$PORT"
else
  die "The app did not start. See logs/app.log (tail -n 50 logs/app.log)."
fi

LAN_IP="$(ipconfig getifaddr en0 2>/dev/null || ipconfig getifaddr en1 2>/dev/null || echo '?')"
cat <<EOF

  ${bold}Router (the one step this script cannot do).${reset} Forward to this laptop, ${bold}$LAN_IP${reset}:
      80/tcp, 443/tcp                  web + certificate        (required)
      3478/udp+tcp, 5349/tcp           TURN                     (screen share)
      49160-49200/udp                  TURN relay range         (screen share)
  Never forward $PORT. Give $LAN_IP a DHCP reservation so the forwards keep pointing here.
  If your router's WAN address differs from ${public_ip:-your public IP}, your ISP uses CGNAT and
  forwarding cannot work (ask for a public IP, or use a tunnel).
EOF

CERT="$BREW_PREFIX/var/lib/caddy/certificates/acme-v02.api.letsencrypt.org-directory/$HOST_NAME/$HOST_NAME.crt"
have_cert() { [ -f "$CERT" ]; }
if ! have_cert && interactive; then
  read -r -p $'\n  Press Enter once the ports are forwarded (Caddy then gets its certificate)… ' _
fi
if wait_for 120 have_cert; then
  ok "HTTPS certificate for $HOST_NAME issued"
  # coturn reads the same certificate for TURN over TLS: start it now that it exists.
  brew services restart coturn >/dev/null
  ok "coturn (re)started"
else
  brew services restart coturn >/dev/null
  warn "no certificate yet. Check ports 80/443 and DNS, then: tail -f $BREW_PREFIX/var/log/caddy/vtt.log"
  warn "re-run \`pnpm public --skip-build\` once it is fixed (TURN over TLS needs the certificate)"
fi

step "7/7 Preflight"
if pnpm -s preflight; then
  preflight_ok=1
else
  preflight_ok=0
fi

echo
if [ "$preflight_ok" -eq 1 ]; then
  printf '%s✓ The table is public at https://%s%s\n' "$green$bold" "$HOST_NAME" "$reset"
else
  printf '%s! Running, but preflight found problems (above).%s\n' "$yellow$bold" "$reset"
fi
cat <<EOF
  Invite links now use https://$HOST_NAME. Test one on your phone over mobile data.
  The app restarts by itself at login; nightly backups run at 04:00.
  pnpm public status   ·   pnpm public stop   ·   logs/app.log
  Local development: \`pnpm public stop\` first, and copy .env.dev back to .env while you work.
EOF
