#!/usr/bin/env bash
# Puts the table on the internet with a Cloudflare quick tunnel (docs/05-hosting-runbook.md).
# No account, no domain, no router settings: cloudflared gives the app a public
# https://<words>.trycloudflare.com address. The address changes every time the
# tunnel starts; scripts/tunnel.sh keeps APP_URL (and so invite links) in step.
#
#   pnpm public [--skip-build]
#   pnpm public status     what is running, and the current public address
#   pnpm public stop       stops the tunnel and the app, restores the dev .env
#
# What `pnpm public` does, every step safe to re-run:
#   1. checks macOS, Homebrew, Node 24+ and pnpm; installs cloudflared if missing
#   2. switches off the old Caddy/coturn/DuckDNS setup if it finds one
#   3. pnpm install + pnpm build
#   4. writes a production .env (a dev .env is kept as .env.dev) and installs
#      the launchd agents (app, tunnel, nightly backup)
#   5. starts the app and the tunnel, and waits for the public address
#   6. runs pnpm preflight
#
# Written for the bash 3.2 that ships with macOS.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
ENV_FILE="$ROOT/.env"
DEV_ENV="$ROOT/.env.dev"
PUBLIC_ENV="$ROOT/.env.public"
GEN="$ROOT/deploy/generated"
AGENTS_DIR="$HOME/Library/LaunchAgents"
GUI="gui/$(id -u)"
AGENTS="com.vtt.app com.vtt.tunnel com.vtt.backup"

bold=$'\033[1m'; green=$'\033[32m'; yellow=$'\033[33m'; red=$'\033[31m'; reset=$'\033[0m'
step() { printf '\n%s==> %s%s\n' "$bold" "$*" "$reset"; }
ok() { printf '  %s✓%s %s\n' "$green" "$reset" "$*"; }
warn() { printf '  %s!%s %s\n' "$yellow" "$reset" "$*"; }
die() { printf '%s✗ %s%s\n' "$red" "$*" "$reset" >&2; exit 1; }

COMMAND="up"
SKIP_BUILD=0

while [ $# -gt 0 ]; do
  case "$1" in
    up | status | stop) COMMAND="$1" ;;
    --skip-build) SKIP_BUILD=1 ;;
    -h | --help) sed -n '2,20p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) die "Unknown option: $1 (see --help)" ;;
  esac
  shift
done

env_value() { [ -f "${2:-$ENV_FILE}" ] && sed -n "s/^$1=//p" "${2:-$ENV_FILE}" | tail -n 1 || true; }
is_production_env() { [ "$(env_value NODE_ENV "${1:-$ENV_FILE}")" = "production" ]; }
agent_loaded() { launchctl print "$GUI/$1" >/dev/null 2>&1; }
agent_gone() { ! agent_loaded "$1"; }
# bootout returns before launchd has finished tearing the service down; a
# bootstrap in that window fails with "5: Input/output error".
unload_agent() {
  agent_loaded "$1" || return 0
  launchctl bootout "$GUI/$1" 2>/dev/null || true
  wait_for 20 agent_gone "$1" || die "$1 did not stop. Try: launchctl bootout $GUI/$1"
}
# lsof exits 1 when nothing listens, which pipefail + set -e would turn into a silent exit.
listener_on() { { lsof -nP -iTCP:"$1" -sTCP:LISTEN 2>/dev/null || true; } | awk 'NR > 1 { print $1 }' | sort -u | tr '\n' ' '; }
app_healthy() { curl -fsS --max-time 3 "http://127.0.0.1:${PORT:-3000}/api/health" >/dev/null 2>&1; }
tunnel_url() { case "$(env_value APP_URL)" in https://*.trycloudflare.com) env_value APP_URL ;; esac; }
public_answers() { [ -n "$(tunnel_url)" ] && curl -fsS --max-time 10 "$(tunnel_url)/api/health" >/dev/null 2>&1; }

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
PORT="$(env_value PORT)"; PORT="${PORT:-3000}"

# ─── status ────────────────────────────────────────────────────────────────
if [ "$COMMAND" = "status" ]; then
  step "VTT hosting status"
  for agent in $AGENTS; do
    if agent_loaded "$agent"; then ok "$agent loaded"; else warn "$agent not loaded"; fi
  done
  if app_healthy; then ok "app answers on 127.0.0.1:$PORT"; else warn "app is not answering on 127.0.0.1:$PORT"; fi
  if [ -z "$(tunnel_url)" ]; then
    warn "no tunnel address in .env yet (APP_URL=$(env_value APP_URL)); see logs/tunnel.log"
  elif public_answers; then
    ok "public address: $(tunnel_url)"
  else
    warn "$(tunnel_url) does not answer; see logs/tunnel.log"
  fi
  exit 0
fi

# ─── stop ──────────────────────────────────────────────────────────────────
if [ "$COMMAND" = "stop" ]; then
  step "Stopping the public table"
  # com.vtt.duckdns is left over from the old Caddy setup.
  for agent in $AGENTS com.vtt.duckdns; do
    if agent_loaded "$agent"; then launchctl bootout "$GUI/$agent" && ok "stopped $agent"; fi
    # Removed too, or launchd would start them again at the next login.
    rm -f "$AGENTS_DIR/$agent.plist"
  done
  if is_production_env && [ -f "$DEV_ENV" ]; then
    mv "$ENV_FILE" "$PUBLIC_ENV"
    mv "$DEV_ENV" "$ENV_FILE"
    ok "development .env is back (the public one is kept as .env.public)"
  fi
  echo "  Data and files are untouched; \`pnpm public --skip-build\` brings everything back."
  exit 0
fi

# ─── up ────────────────────────────────────────────────────────────────────
step "1/6 Checking tools"
command -v node >/dev/null || die "Node 24+ is required (brew install node@24)."
node_major="$(node -p 'process.versions.node.split(".")[0]')"
[ "$node_major" -ge 24 ] || die "Node $node_major found; 24+ is required (brew install node@24)."
command -v pnpm >/dev/null || die "pnpm is required (corepack enable, or brew install pnpm)."
ok "node $(node -v), pnpm $(pnpm -v)"
if ! command -v cloudflared >/dev/null; then
  echo "  installing cloudflared…"
  brew install cloudflared
fi
ok "cloudflared $(cloudflared --version 2>&1 | awk '{ print $3; exit }')"
for config in "$HOME/.cloudflared/config.yml" "$HOME/.cloudflared/config.yaml"; do
  # cloudflared refuses to start a quick tunnel while a config file exists.
  [ -f "$config" ] && die "Quick tunnels do not start while $config exists. Rename it (e.g. to config.yml.off) and run again."
done

step "2/6 Old hosting setup"
cleaned=0
if [ -f "$AGENTS_DIR/com.vtt.duckdns.plist" ]; then
  agent_loaded com.vtt.duckdns && launchctl bootout "$GUI/com.vtt.duckdns" 2>/dev/null || true
  rm -f "$AGENTS_DIR/com.vtt.duckdns.plist"
  ok "removed the DuckDNS updater"
  cleaned=1
fi
for formula in caddy coturn; do
  if brew services list 2>/dev/null | awk -v name="$formula" '$1 == name && $2 != "none" && $2 != "stopped" { found = 1 } END { exit !found }'; then
    brew services stop "$formula" >/dev/null 2>&1 || true
    ok "stopped $formula (\`brew uninstall $formula\` removes it for good)"
    cleaned=1
  fi
done
for stale in Caddyfile turnserver.conf com.vtt.duckdns.plist; do
  if [ -f "$GEN/$stale" ]; then rm -f "$GEN/$stale"; cleaned=1; fi
done
if [ "$cleaned" -eq 1 ]; then
  warn "if you forwarded ports on your router for the old setup (80, 443, 3478, 5349,"
  warn "49160-49200), delete those rules now: nothing needs them any more"
else
  ok "nothing to clean up"
fi

step "3/6 Installing and building"
if [ "$SKIP_BUILD" -eq 1 ]; then
  ok "skipped (--skip-build)"
else
  pnpm install --frozen-lockfile
  pnpm build
fi

step "4/6 Production settings (.env) and agents"
if is_production_env; then
  case "$(env_value APP_URL)" in
    http://localhost* | https://*.trycloudflare.com)
      ok ".env is already the public one (secrets kept)" ;;
    *)
      # A production .env from the old setup: keep its secrets, drop the laptop
      # coturn and DuckDNS it relied on. The tunnel agent sets APP_URL.
      cp -p "$ENV_FILE" "$ENV_FILE.$(date +%Y%m%d-%H%M%S).bak"
      tmp="$(mktemp)"
      awk '
        /^(TURN_HOST|TURN_SECRET|TURN_TTL|DUCKDNS_TOKEN)=/ { print "# " $0 "   (old self-hosted setup)"; next }
        { print }
      ' "$ENV_FILE" >"$tmp"
      cat "$tmp" >"$ENV_FILE" && rm -f "$tmp"
      chmod 600 "$ENV_FILE"
      ok "kept .env's secrets; the old TURN and DuckDNS lines are commented out (copy in .env.*.bak)" ;;
  esac
elif [ -f "$PUBLIC_ENV" ]; then
  [ -f "$ENV_FILE" ] && mv "$ENV_FILE" "$DEV_ENV"
  mv "$PUBLIC_ENV" "$ENV_FILE"
  ok "restored the public .env (your dev .env is kept as .env.dev)"
else
  [ -f "$ENV_FILE" ] && cp -p "$ENV_FILE" "$DEV_ENV" && ok "kept your dev .env as .env.dev"
  pnpm -s setup-host --init --force >/dev/null
  ok "wrote a production .env with a fresh secret (mode 600)"
fi
PORT="$(env_value PORT)"; PORT="${PORT:-3000}"

pnpm -s setup-host >/dev/null
mkdir -p "$AGENTS_DIR"
for agent in $AGENTS; do
  cp "$GEN/$agent.plist" "$AGENTS_DIR/"
  ok "$agent.plist → ~/Library/LaunchAgents"
done

step "5/6 Starting the app and the tunnel"
# A dev server on the app's port would make the agent crash-loop.
holder="$(listener_on "$PORT")"
if [ -n "$holder" ] && ! agent_loaded com.vtt.app; then
  die "Port $PORT is in use by: $holder (a dev server?). Stop it, then run again."
fi
for agent in $AGENTS; do
  unload_agent "$agent"
done
launchctl bootstrap "$GUI" "$AGENTS_DIR/com.vtt.app.plist"
launchctl bootstrap "$GUI" "$AGENTS_DIR/com.vtt.backup.plist"
wait_for 90 app_healthy || die "The app did not start. See logs/app.log (tail -n 50 logs/app.log)."
ok "app answers on 127.0.0.1:$PORT"

# Forget the previous address so we wait for the new one, not a dead one.
old_url="$(tunnel_url)"
launchctl bootstrap "$GUI" "$AGENTS_DIR/com.vtt.tunnel.plist"
new_address() { [ -n "$(tunnel_url)" ] && [ "$(tunnel_url)" != "$old_url" ]; }
wait_for 60 new_address || die "The tunnel gave no address within a minute. See logs/tunnel.log (tail -n 30 logs/tunnel.log)."
ok "tunnel address: $(tunnel_url)"
# tunnel.sh restarts the app with the new APP_URL: give it a moment to go down first.
# The new address also takes a few seconds to resolve everywhere.
sleep 3
wait_for 60 app_healthy || die "The app did not come back after the address change. See logs/app.log."
if wait_for 60 public_answers; then
  ok "$(tunnel_url) answers"
else
  warn "$(tunnel_url) does not answer yet; new addresses can take a minute. Check: pnpm public status"
fi

step "6/6 Preflight"
if pnpm -s preflight; then
  preflight_ok=1
else
  preflight_ok=0
fi

echo
if [ "$preflight_ok" -eq 1 ]; then
  printf '%s✓ The table is public at %s%s\n' "$green$bold" "$(tunnel_url)" "$reset"
else
  printf '%s! Running, but preflight found problems (above).%s\n' "$yellow$bold" "$reset"
fi
cat <<EOF
  Copy invite links from the app now: they use this address. It changes whenever the tunnel
  restarts (this script, a reboot, a crash); then copy the links again.
  pnpm public status   ·   pnpm public stop   ·   logs/app.log, logs/tunnel.log
EOF
