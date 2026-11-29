# 05 — Hosting Runbook (laptop + public link)

This is the operational document: what to install, what to check before a session, and what to
do when something breaks. Read it once, then use the checklist. The README's
[Going public](../README.md#going-public) section is the short version.

## 1. Topology

```
Players ──HTTPS 443──▶ Cloudflare edge ──(outbound tunnel)──▶ cloudflared on the laptop
                       <words>.trycloudflare.com                     │
                                                          http://127.0.0.1:3000
                                                                     ▼
                                                      Node app (REST + WSS + files)

GM ◀──── WebRTC screen share, peer to peer (paths found with STUN) ────▶ Players
```

The Node app **must** bind `127.0.0.1`. It is never exposed directly. `cloudflared` opens an
outbound connection to Cloudflare, which serves a public `https://<words>.trycloudflare.com`
address with its own certificate and forwards every request (WebSockets included) to the app.

This is a Cloudflare **quick tunnel**: no account, no domain, no router settings, and it works
behind CGNAT and on networks you do not control. The trade-offs:

- **The address changes every time the tunnel starts**: each `pnpm public`, each reboot, each
  cloudflared crash. `scripts/tunnel.sh` writes the new address to `.env` and restarts the app,
  so links the app shows are always current, but links you already sent stop working. Copy
  invite links again after any restart.
- **No uptime guarantee.** Cloudflare offers quick tunnels for testing; they are capped at 200
  requests in flight (plenty for a table of nine).
- **Request bodies are capped at 100 MB** by Cloudflare. Map uploads (50 MB) are fine; campaign
  imports larger than 100 MB must be done locally (§9).
- **Cloudflare is in the path.** It terminates TLS for the public address, so it could in
  principle see traffic. Media (screen share) does not go through it.
- **Screen share uses a public STUN server** (Cloudflare's by default, `STUN_URLS`) to find a
  direct path between the GM and each player. That works on most home and mobile networks. A
  player behind a strict firewall or symmetric NAT needs a TURN relay, which you can add (§5).

A fixed address needs a named tunnel and a domain on Cloudflare; that is not scripted here.

## 2. Requirements

- A Mac on macOS with Homebrew, Node 24+ and pnpm. `cloudflared` is installed by the script.
- No Cloudflare account. Players need nothing but the link.
- No `~/.cloudflared/config.yml`: quick tunnels refuse to start while one exists. The script
  stops and tells you if it finds one.

## 3. First-time setup

**One command:** `pnpm public` does everything. It is safe to re-run.

1. Checks the tools; installs `cloudflared` with Homebrew if missing.
2. Switches off the old Caddy/coturn/DuckDNS setup if it finds one (see §3.2).
3. `pnpm install` and `pnpm build`.
4. Writes a production `.env` (`pnpm setup-host --init`); an existing dev `.env` is kept as
   `.env.dev`. Installs the launchd agents.
5. Starts the app, then the tunnel. When cloudflared prints its address, `tunnel.sh` writes it
   to `.env` as `APP_URL` and restarts the app; the script waits until the address answers.
6. Runs `pnpm preflight`.

`pnpm public status` shows what is running and the current address; `pnpm public stop` stops the
tunnel and the app, removes the agents (so they do not come back at login) and puts your
development `.env` back. The production one is parked as `.env.public` and restored by the next
`pnpm public`, so its secret is kept.

### 3.1 By hand

```bash
brew install cloudflared node@24 pnpm
pnpm install && pnpm build
pnpm setup-host --init       # writes .env (random secret, mode 600) and renders deploy/generated/*
cp deploy/generated/com.vtt.*.plist ~/Library/LaunchAgents/
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.vtt.app.plist      # the app, at login
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.vtt.backup.plist   # nightly 04:00
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.vtt.tunnel.plist   # the tunnel
grep APP_URL .env            # the trycloudflare.com address, once the tunnel is up
pnpm preflight
```

### 3.2 Moving from the old Caddy + coturn setup

Earlier versions forwarded router ports to Caddy and coturn and used a DuckDNS name. `pnpm public`
cleans that up: it removes the DuckDNS agent, stops the `caddy` and `coturn` services, deletes the
old generated configs, and keeps the existing production `.env`'s session secret. The old `TURN_*`
and `DUCKDNS_TOKEN` lines are commented out (a copy of the old file is kept as `.env.*.bak`).

Two things it cannot do for you:

- **Delete the router's port forwards** (80, 443, 3478, 5349, 49160–49200). Nothing listens on
  them any more, but there is no reason to leave them open.
- **Uninstall the old tools**, if you want the disk space back: `brew uninstall caddy coturn`.

### What gets generated

Templates live in `deploy/templates/`; rendered files in `deploy/generated/` (gitignored).

- **com.vtt.app.plist**: `pnpm serve` at login, restarted if it crashes, logs to `logs/app.log`.
- **com.vtt.tunnel.plist**: `scripts/tunnel.sh` (as `pnpm tunnel`, so it gets the same ~/Documents access as the app) at login, restarted if it exits, logs to
  `logs/tunnel.log`. It runs `cloudflared tunnel --url http://127.0.0.1:3000`, and on each new
  address rewrites `APP_URL` in `.env` (only a production `.env`) and runs
  `launchctl kickstart -k gui/<uid>/com.vtt.app`.
- **com.vtt.backup.plist**: `pnpm backup --kind nightly` at 04:00 (or at next wake).

## 4. Application environment

`.env` (mode 600, gitignored), as written by `pnpm setup-host --init`:

```dotenv
NODE_ENV=production
HOST=127.0.0.1
PORT=3000
DATA_DIR=./data
APP_URL=http://localhost:3000        # replaced by the tunnel's https:// address
SESSION_SECRET=<48 random bytes>
# STUN_URLS=stun:stun.cloudflare.com:3478
# TURN_HOST=turn.example.com
# TURN_SECRET=<its static-auth-secret, 16+ characters>
# TURN_TTL=3600
# ROLL_RETENTION_DAYS=90
```

In production the app refuses to start with a default or short `SESSION_SECRET` (< 32
characters) or a `TURN_SECRET` under 16 characters when `TURN_HOST` is set. When `APP_URL` is
`https://`, cookies are `Secure` and the app sends HSTS itself (the tunnel adds no headers).
Invite links are built from `APP_URL` each time they are shown, so they follow the tunnel.
`RATE_LIMIT_EXEMPT_LOOPBACK` is a test-only switch; preflight fails if it is set in production.

## 5. Screen share: STUN and optional TURN

Screen share is peer to peer: the GM's browser sends video straight to each player. To find a
path through two home routers, browsers ask a STUN server "what is my public address?".

- **`STUN_URLS`** (comma-separated, default `stun:stun.cloudflare.com:3478`). Free, needs no
  account, and only ever sees IP addresses, never the video. Set it empty (`STUN_URLS=`) for a
  LAN-only table with no third-party server at all.
- **TURN (optional)** relays the video when no direct path exists (symmetric NAT, some mobile
  carriers, corporate networks). A TURN server needs public UDP ports, so it cannot run behind
  the tunnel; run coturn on a small VPS with `use-auth-secret` and set `TURN_HOST` and `TURN_SECRET`
  to its name and secret. The app then mints short-lived credentials per player at `/api/turn`
  (`apps/server/src/lib/turn-credentials.ts`):

  ```
  username   = "<unixExpiry>:<memberId>"          // e.g. 1763000000:mem_abc
  credential = base64( HMAC-SHA1(static-auth-secret, username) )
  ttl        = 3600 seconds
  ```

  The secret never leaves the server, and kicked seats are refused. Preflight checks the TURN
  server's STUN, TLS and authentication when `TURN_HOST` is set.

Without TURN, a player whose network blocks the direct path sees "ask the GM to share the map as
an image", and the GM's bar names them. Handouts always work.

## 6. Starting a session

```bash
cd ~/Documents/projects/Rol\ Games/vtt
pnpm public status               # note the current address
pnpm backup --kind pre-session   # kept forever, unlike nightlies
pnpm preflight                   # everything below must be ✓
```

Send players fresh invite links (copy them from the app: they use the current address). The
`com.vtt.app` agent already runs the app (`pnpm serve` under `caffeinate -dimsu`, so the lid and
sleep settings do not interrupt play). Players see a "GM offline" banner if the host stops
responding and resync automatically on return — unless the tunnel restarted, in which case the
address changed and they need a new link.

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
| tunnel | cloudflared is not running, or `logs/tunnel.log` shows a newer address than `APP_URL` | |
| public URL | not reachable, or reaches a **different** server (compares a per-process id from `/api/health`) | HSTS or CSP header missing |
| TLS certificate | ≤ 1 day left | ≤ 7 days left |
| STUN | | the `STUN_URLS` server does not answer, or `STUN_URLS` is empty |
| TURN (only with `TURN_HOST`) | no STUN answer on 3478/udp; an authenticated Allocate fails (`TURN_SECRET` ≠ the server's secret) | 5349/tls unreachable |

`pnpm preflight --local` skips the internet-facing checks. The public URL check goes out through
Cloudflare from the laptop, so a pass means the internet reaches this app.

## 7. Pre-session checklist

- [ ] `pnpm backup --kind pre-session`
- [ ] `pnpm preflight` — all ✓ (tunnel running, public URL reaches this app, STUN answers)
- [ ] Fresh invite links sent (the address changes whenever the tunnel restarts)
- [ ] Laptop on power, `caffeinate` active, Wi-Fi/Ethernet stable
- [ ] Invite link opens on your phone **over mobile data**, not Wi-Fi
- [ ] A screen share reaches that phone over mobile data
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
| `pnpm public`: "Quick tunnels do not start while … config.yml exists" | A named-tunnel config from earlier Cloudflare use | Rename `~/.cloudflared/config.yml` and re-run |
| `pnpm public`: "The tunnel gave no address within a minute" | No internet, or Cloudflare refused the quick tunnel (rate limit) | `tail -n 30 logs/tunnel.log`; wait a minute and re-run |
| Players' links stopped working | The tunnel restarted (reboot, crash, `pnpm public`) and got a new address | `pnpm public status`, then copy fresh invite links from the app |
| Preflight: "running at …, but APP_URL is …" | `tunnel.sh` could not update `.env` (not production?) | `pnpm public --skip-build` |
| Preflight: "cloudflared is not running" | `pnpm public stop`, or the agent is crash-looping | `pnpm public --skip-build`; check `logs/tunnel.log` |
| Page loads, socket never connects | Something between the app and cloudflared strips the upgrade | The tunnel must point straight at `http://127.0.0.1:3000` |
| "Slow down" errors for everyone | All traffic appears to come from one IP | cloudflared sets `X-Forwarded-For`; never expose port 3000 directly |
| Campaign import fails with 413 | Cloudflare caps request bodies at 100 MB | Import locally, before the session: `pnpm public stop`, `pnpm dev`, import at <http://localhost:5173> (same `data/`), then `pnpm public --skip-build` (new address) |
| Screen share fails for one player only | Their network blocks direct WebRTC (symmetric NAT, strict firewall) | Add a TURN server (§5); meanwhile share the map as an image |
| Screen share fails for every remote player | STUN unreachable or `STUN_URLS` empty | Preflight's STUN line; check `STUN_URLS` in `.env` |
| Everything freezes at random | Laptop sleep | `caffeinate`, disable "sleep on battery", check `pmset -g` |
| iPad tab reloads during play | Texture memory | Use tiled maps, cap DPR, reduce simultaneous lights |
| Players see stale tokens after wake | Missed snapshots | Client auto-resyncs on `rev` gap; reload to force |
| App will not start: "Refusing to start in production" | Weak secret in `.env` | `pnpm setup-host --init --force` (new secret) or fix by hand |
| App will not start: port 3000 in use | `pnpm dev` still running | Stop it; `pnpm public stop` before developing |

## 10. Security posture

- **Exposure:** the app binds loopback; the only public entry point is the tunnel address on 443.
  No ports are open on the router and nothing on the laptop listens publicly. The address is
  random and changes on every start, which is not a security control but does limit how long a
  leaked link points anywhere.
- **Headers:** the app sends HSTS (when `APP_URL` is https), `nosniff`, `no-referrer`, a minimal
  `Permissions-Policy`, and a same-origin CSP in production: `script-src 'self'` (no inline
  script, no `eval` — Pixi runs through its eval-free module), `style-src 'self'` plus inline
  style *attributes* only, `connect-src 'self'` and the app's own `wss://` origin,
  `frame-ancestors 'none'`, `object-src 'none'`, and no third-party origins anywhere. The E2E
  suite runs in production mode, so a CSP violation fails the build.
- **Two-factor:** turn it on from the campaigns page (any authenticator app); save the recovery
  codes. Recommended for any table reachable from the internet.
- **Hidden information:** players are only sent the tokens they can see.
- **Auth:** GM password with scrypt (OWASP parameters), server-side sessions, `httpOnly`
  `SameSite=Lax` cookies, `Secure` over HTTPS. Players: 128-bit invite codes, hashed at rest,
  24 h TTL, usage caps, revocable; kicked seats are refused at the socket, at join and for TURN.
- **Rate limits:** HTTP 300 req/min/IP overall; login and setup 5/min; joins 10/min/IP (invite
  preview 30/min); uploads 20/min; **socket handshakes 30/min/IP**. Per socket: 120 mutations
  per 10 s, 50 ephemeral events per second, 10 resyncs per 10 s, 20 rolls per 10 s, 300 signalling
  messages per 10 s. Client IPs come from `X-Forwarded-For` only when the direct peer is loopback
  (cloudflared connects over loopback).
- **Validation:** every socket payload and REST body through Zod; ownership and roles checked on
  the server; uploads re-encoded by `sharp`; players cannot upload.
- **Dependencies:** `pnpm audit --prod` runs in CI. No third-party scripts, fonts or analytics.
  Two outside services are in the path by design: Cloudflare (TLS and transport for the tunnel)
  and the STUN server (sees IP addresses only; `STUN_URLS=` turns it off).
- **Secrets:** `.env` mode 600 (preflight checks); every `.env.*` copy is gitignored; nothing
  secret in the client bundle.
- **Imports:** campaign archives are checked entry by entry (sizes, CRCs, names, content hashes)
  before anything is written.
