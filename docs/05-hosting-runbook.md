# 05 — Hosting Runbook (laptop + public link)

This is the operational document: what to install, what to forward, what to check before a
session, and what to do when something breaks. Read it once, then use the checklist.

## 1. Topology

```
Internet ──443/tcp──▶ Caddy ──127.0.0.1:3000──▶ Node app (REST + WSS + files)
         ──3478/udp+tcp──▶ coturn (STUN/TURN)
         ──5349/tcp──▶ coturn (TURN over TLS)
         ──49160-49200/udp──▶ coturn (relay range)
```

The Node app **must** bind `127.0.0.1`. It is never exposed directly. Caddy is the only public
HTTP listener; coturn is the only public UDP service.

## 2. Ports to forward on the router

| Port | Proto | Purpose | Required |
|---|---|---|---|
| 80 | tcp | ACME HTTP-01 challenge (Caddy renewals) | yes |
| 443 | tcp | HTTPS + WSS | yes |
| 3478 | udp | STUN / TURN | yes (screen share) |
| 3478 | tcp | TURN fallback | recommended |
| 5349 | tcp | TURN over TLS (restrictive networks) | recommended |
| 49160–49200 | udp | TURN relay range (narrow range on purpose) | yes (screen share) |

Do **not** forward 3000, 5173, or the SQLite file. Do not use the default 49152–65535 relay
range; a 40-port window is plenty for a table of nine and is far less attractive to abuse.

## 3. DNS

1. Create a free DuckDNS subdomain, e.g. `mygame.duckdns.org`, pointing at your public IP.
2. Put the DuckDNS token in `.env` as `DUCKDNS_TOKEN=…`; the generated `com.vtt.duckdns` agent
   refreshes the record every 5 minutes, because home IPs drift.
3. HTTP-01 validation works with a plain Caddy build — no DNS plugin required (port 80 must be
   forwarded for issuance and renewal).

A real domain later is nicer to read aloud and lets you use DNS-01 (no port 80 needed).

## 4. First-time setup (macOS, native — not Docker)

Target: a fresh laptop to a playable table in about 20 minutes, most of it downloads.

**One command:** `pnpm public --host mygame.duckdns.org` runs every step below: it installs
Caddy and coturn, builds, writes the production `.env` (a dev `.env` is kept as `.env.dev`), points
DuckDNS at you, installs the configs and agents, starts everything, waits for the certificate and
runs preflight. It is safe to re-run. Port forwarding (§2) is the one manual step, and the script
prints it. `pnpm public status` shows what is running; `pnpm public stop` stops it all.

By hand:

```bash
brew install caddy coturn node@24 pnpm            # ~5 min
git clone <repo> ~/Documents/projects/Rol\ Games/vtt && cd "$_"
pnpm install && pnpm build                        # ~2 min
pnpm setup-host --init --host mygame.duckdns.org  # writes .env (random secrets, mode 600)
                                                  # and renders deploy/generated/*
```

`pnpm setup-host` prints the exact install commands for this machine. In short:

```bash
cp deploy/generated/Caddyfile /opt/homebrew/etc/Caddyfile && brew services restart caddy
cp deploy/generated/turnserver.conf /opt/homebrew/etc/turnserver.conf && brew services restart coturn
cp deploy/generated/com.vtt.*.plist ~/Library/LaunchAgents/
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.vtt.app.plist      # the app, at login
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.vtt.backup.plist   # nightly 04:00
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.vtt.duckdns.plist  # IP updates
```

Then forward the router ports (§2), give the laptop a DHCP reservation (the script prints its LAN
address), and run `pnpm preflight` until it is green.

Why native: Docker Desktop on macOS runs in a VM, which rewrites the TURN relay address and
mangles the UDP port range. Screen share then fails exactly when NAT traversal matters.

### What gets generated

Templates live in `deploy/templates/`; rendered files in `deploy/generated/` (gitignored, since
`turnserver.conf` carries the TURN secret).

- **Caddyfile**: TLS for the host, `reverse_proxy 127.0.0.1:3000`, 60 MB request bodies (520 MB
  for campaign imports only), HSTS,
  `nosniff`, `no-referrer`, a `Permissions-Policy` that allows only `display-capture`, rolled
  JSON logs. Caddy upgrades WebSockets on its own and sets `X-Forwarded-For`, which the app trusts
  only from loopback.
- **turnserver.conf**: `external-ip=<public>/<LAN>` (coturn must advertise the public address;
  rerun `pnpm setup-host` and restart coturn if your public IP changes — preflight checks),
  `use-auth-secret` with the same secret as `.env`, relay ports
  49160–49200, Caddy's certificate for TURN over TLS on 5349 (read from
  `/opt/homebrew/var/lib/caddy/…`, where `brew services` keeps Caddy's data; restart coturn after
  Caddy renews it),
  quotas, and **no relaying into private networks** (`denied-peer-ip` for 10/8, 172.16/12,
  192.168/16, loopback, link-local, CGNAT and IPv6 ULA) except this laptop's own LAN address.
  Without that, anyone with credentials could use coturn to reach devices on your home network.
- **com.vtt.app.plist**: `pnpm serve` at login, restarted if it crashes, logs to `logs/app.log`.
- **com.vtt.backup.plist**: `pnpm backup --kind nightly` at 04:00 (or at next wake).
- **com.vtt.duckdns.plist**: the DNS updater (only for `*.duckdns.org` hosts).

Ephemeral TURN credentials (TURN REST API), minted by `/api/turn` and by `pnpm preflight` with
the same function (`apps/server/src/lib/turn-credentials.ts`):

```
username   = "<unixExpiry>:<memberId>"          // e.g. 1763000000:mem_abc
credential = base64( HMAC-SHA1(static-auth-secret, username) )
ttl        = 3600 seconds
```

The secret never leaves the server, and kicked seats are refused. Rotate it (edit `.env`, rerun
`pnpm setup-host`, reinstall `turnserver.conf`, restart coturn and the app) if it ever leaks.

## 5. Application environment

`.env` (mode 600, gitignored), as written by `pnpm setup-host --init`:

```dotenv
NODE_ENV=production
HOST=127.0.0.1
PORT=3000
DATA_DIR=./data
APP_URL=https://mygame.duckdns.org
SESSION_SECRET=<48 random bytes>
TURN_HOST=mygame.duckdns.org
TURN_SECRET=<48 random bytes; coturn's static-auth-secret>
TURN_TTL=3600
# DUCKDNS_TOKEN=<from duckdns.org>
# ROLL_RETENTION_DAYS=90
```

In production the app refuses to start with a default or short `SESSION_SECRET` (< 32
characters) or a `TURN_SECRET` under 16 characters when `TURN_HOST` is set. Cookies are `Secure`
whenever `APP_URL` is `https://`. `RATE_LIMIT_EXEMPT_LOOPBACK` is a test-only switch; preflight
fails if it is set in production.

## 6. Starting a session

```bash
cd ~/Documents/projects/Rol\ Games/vtt
pnpm backup --kind pre-session   # kept forever, unlike nightlies
pnpm preflight                   # everything below must be ✓
pnpm serve                       # or let the com.vtt.app agent run it
```

`pnpm serve` wraps the process in `caffeinate -dimsu` on macOS so the lid/sleep settings do not
interrupt play. Players see a "GM offline" banner if the host stops responding and resync
automatically on return.

### What preflight checks

| Check | Fails when | Warns when |
|---|---|---|
| node | < 24 | |
| `.env` | missing with a public `APP_URL` | readable by others (fix: `chmod 600 .env`) |
| secrets (production) | weak/default session secret; test-only rate-limit switch set | `NODE_ENV` is not production with a public URL |
| data dir | not writable; < 0.5 GB free | < 5 GB free |
| database | `PRAGMA quick_check` not ok | migrations pending (applied on start) |
| backups | | none, or newest older than 7 days |
| local API | not running (when checking the public side) | |
| DNS | the name does not resolve | |
| public URL | not reachable, or reaches a **different** server (compares a per-process id from `/api/health`) | HSTS or CSP header missing |
| TLS certificate | ≤ 1 day left | ≤ 7 days left |
| port 80 | | not redirecting to HTTPS (renewal needs it) |
| STUN 3478/udp | coturn does not answer a Binding request | |
| TURN 5349/tls | | unreachable |
| TURN auth | an authenticated Allocate fails (`TURN_SECRET` ≠ coturn's secret) | |

`pnpm preflight --local` skips the internet-facing checks (useful before the router is set up).

## 7. Pre-session checklist

- [ ] `pnpm backup --kind pre-session`
- [ ] `pnpm preflight` — all ✓ (DNS points here, public URL reaches this app, cert > 7 days,
      STUN answers, TURN accepts the secret)
- [ ] Laptop on power, `caffeinate` active, Wi-Fi/Ethernet stable
- [ ] Ports 80/443/3478/5349 + relay range still forwarded (router reboots forget)
- [ ] Invite link opens on your phone **over mobile data**, not Wi-Fi
- [ ] A screen share reaches that phone over mobile data (proves TURN end to end)
- [ ] Audio devices / Discord set up (voice is out of scope)

## 8. Backups and restore

`pnpm backup [--kind nightly|pre-session|manual]` writes `backups/<timestamp>-<kind>/`:

- `vtt.db` via SQLite's online backup (safe while the app runs), then `PRAGMA integrity_check`
  on the copy; a failed check deletes the partial backup and exits non-zero;
- `uploads/`, `thumbs/`, `tiles/` **hard-linked** (asset files are content-addressed and never
  rewritten, so a backup costs almost no disk), with a copy fallback across volumes;
- `manifest.json`: kind, app version, applied migrations, row counts, file counts and sizes.

Retention: the newest 14 nightly backups (`--keep-nightly N`); pre-session and manual backups are
never deleted automatically.

Restore:

```bash
# stop the app first (launchctl bootout gui/$(id -u)/com.vtt.app, or Ctrl-C)
pnpm restore latest            # or a backup name; refuses while the app answers
pnpm serve
```

The current data directory is moved aside to `data.before-restore-<timestamp>` (never deleted),
the backup is verified and copied in, and pending migrations are applied so an older backup comes
back on the current schema.

**Drill it:** `pnpm drill` runs the whole cycle in a throwaway directory against a real server —
live table, live backup, more changes, stop, restore, start — and checks that the campaign, the
map file, the GM login, the token, the `rev`, the roll and the player's seat all come back. It
takes about 5 seconds and runs in CI.

Rolls and chat of sessions that ended more than `ROLL_RETENTION_DAYS` (default 90) ago are pruned
when the app starts; campaigns, scenes and sessions are never pruned.

## 9. Troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| Players get "not secure" / no join | Cert not issued, port 80 blocked | `pnpm preflight`; check `logs` and Caddy's log; verify the DNS A record |
| Preflight: "public URL reaches a different server" | DNS points elsewhere, or another machine answers on 443 | Update DuckDNS; check the router forwards to this laptop's reserved LAN address |
| Preflight: "TURN_SECRET differs" | `.env` and `turnserver.conf` drifted | Rerun `pnpm setup-host`, reinstall `turnserver.conf`, restart coturn |
| Preflight: "coturn advertises 192.168…" | `external-ip` missing or stale (public IP changed) | Rerun `pnpm setup-host`, reinstall `turnserver.conf`, restart coturn |
| Page loads, socket never connects | Proxy not passing upgrade | Caddy `reverse_proxy` only; remove any extra `handle` that strips headers |
| Socket connects then drops every ~60 s | Idle timeout at router/ISP | Caddy keeps WSS alive; check router ALG/firewall |
| "Slow down" errors for everyone | All traffic appears to come from one IP | Caddy must sit in front (it sets `X-Forwarded-For`); never expose port 3000 |
| Screen share black or fails | UDP blocked / TURN down | Preflight STUN/TURN lines; verify 3478, relay range; try TURN/TLS 5349 |
| Screen share works for some, not others | Symmetric NAT on one side | TURN is mandatory for those peers; confirm relay range |
| GM's bar says a player "cannot connect" | Their network blocks UDP and TURN is unreachable | Fix TURN (above); meanwhile share the map as an image |
| Share works on the LAN, not for remote players | No TURN: the app uses no public STUN servers by design | Set up coturn (§4–5) |
| Everything freezes at random | Laptop sleep | `caffeinate`, disable "sleep on battery", check `pmset -g` |
| iPad tab reloads during play | Texture memory | Use tiled maps, cap DPR, reduce simultaneous lights |
| Players see stale tokens after wake | Missed snapshots | Client auto-resyncs on `rev` gap; reload to force |
| App will not start: "Refusing to start in production" | Weak secret in `.env` | `pnpm setup-host --init --host … --force` (new secrets) or fix by hand |

## 10. Security posture

- **Exposure:** the app binds loopback; only Caddy (80/443) and coturn (3478, 5349, relay range)
  are public. coturn refuses to relay into private networks.
- **Headers:** Caddy sends HSTS, `nosniff`, `no-referrer`, a minimal `Permissions-Policy`. The app
  sends a same-origin CSP in production: `script-src 'self'` (no inline script, no `eval` — Pixi
  runs through its eval-free module), `style-src 'self'` plus inline style *attributes* only,
  `connect-src 'self'` and the app's own `wss://` origin, `frame-ancestors 'none'`,
  `object-src 'none'`, and no third-party origins anywhere. The E2E suite runs in production mode,
  so a CSP violation fails the build.
- **Two-factor:** turn it on from the campaigns page (any authenticator app); save the recovery
  codes. Recommended for any table reachable from the internet.
- **Hidden information:** players are only sent the tokens they can see.
- **Auth:** GM password with scrypt (OWASP parameters), server-side sessions, `httpOnly`
  `SameSite=Lax` cookies, `Secure` over HTTPS. Players: 128-bit invite codes, hashed at rest,
  24 h TTL, usage caps, revocable; kicked seats are refused at the socket, at join and for TURN.
- **Rate limits:** HTTP 300 req/min/IP overall; login and setup 5/min; joins 10/min/IP (invite
  preview 30/min); uploads 20/min; **socket handshakes 30/min/IP**. Per socket: 120 mutations
  per 10 s, 50 ephemeral events per second, 10 resyncs per 10 s, 20 rolls per 10 s, 300 signalling
  messages per 10 s. Client IPs come from `X-Forwarded-For` only when the direct peer is loopback.
- **Validation:** every socket payload and REST body through Zod; ownership and roles checked on
  the server; uploads re-encoded by `sharp`; players cannot upload.
- **Dependencies:** `pnpm audit --prod` runs in CI (clean at Phase 8). No third-party scripts,
  fonts, analytics or STUN servers.
- **Secrets:** `.env` mode 600 (preflight checks); generated `turnserver.conf` mode 600; nothing
  secret in the client bundle; the DuckDNS agent reads its token from `.env` at run time.
- **Imports:** campaign archives are checked entry by entry (sizes, CRCs, names, content hashes)
  before anything is written.
