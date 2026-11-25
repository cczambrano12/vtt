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
2. Install the DuckDNS updater (or run `curl "https://www.duckdns.org/update?domains=…&token=…"`
   from `scripts/preflight.ts` on boot) because home IPs drift.
3. HTTP-01 validation works with a plain Caddy build — no DNS plugin required.

A real domain later is nicer to read aloud and lets you use DNS-01 (no port 80 needed).

## 4. Install (macOS, native — not Docker)

```bash
brew install caddy coturn node@24 pnpm
brew services start caddy        # after writing /opt/homebrew/etc/Caddyfile
brew services start coturn       # after writing /opt/homebrew/etc/turnserver.conf
```

Why native: Docker Desktop on macOS runs in a VM, which rewrites the TURN relay address and
mangles the UDP port range. Screen share then fails exactly when NAT traversal matters.

### Caddyfile

```caddyfile
mygame.duckdns.org {
	encode zstd gzip
	request_body {
		max_size 60MB
	}
	reverse_proxy 127.0.0.1:3000

	header {
		Strict-Transport-Security "max-age=31536000; includeSubDomains"
		X-Content-Type-Options "nosniff"
		Referrer-Policy "no-referrer"
		Permissions-Policy "camera=(), microphone=(), geolocation=()"
		-Server
	}

	log {
		output file /opt/homebrew/var/log/caddy/vtt.log
		format json
	}
}
```

Caddy upgrades WebSockets automatically; there is no special directive. `X-Forwarded-For` is
set for you — the app trusts it only from loopback (`trustProxy: 'loopback'`).

### turnserver.conf

```conf
realm=vtt.local
listening-port=3478
tls-listening-port=5349
fingerprint
use-auth-secret
static-auth-secret=REPLACE_WITH_LONG_RANDOM
min-port=49160
max-port=49200
no-multicast-peers
no-cli
no-tcp-relay=false
cert=/opt/homebrew/etc/coturn/fullchain.pem
pkey=/opt/homebrew/etc/coturn/privkey.pem
```

Ephemeral credentials (TURN REST API), minted by `/api/turn`:

```
username   = "<unixExpiry>:<memberId>"          // e.g. 1763000000:mem_abc
credential = base64( HMAC-SHA1(static-auth-secret, username) )
ttl        = 3600 seconds
```

The secret never leaves the server. Expired credentials cannot relay. Rotate the secret and
restart coturn if it ever leaks.

## 5. Application environment

`.env` (mode 0600, gitignored):

```dotenv
NODE_ENV=production
HOST=127.0.0.1
PORT=3000
DATA_DIR=./data
APP_URL=https://mygame.duckdns.org
SESSION_SECRET=<32+ random bytes, base64>
TURN_SECRET=<same as static-auth-secret>
TURN_HOST=mygame.duckdns.org
TURN_TTL=3600
```

Generate secrets with `openssl rand -base64 48`. The app refuses to start in production with a
default/short secret.

## 6. Starting a session

```bash
cd ~/Documents/projects/Rol\ Games/vtt
pnpm preflight          # pre-flight: node, disk, API, DNS, TLS, STUN/TURN
pnpm serve           # caffeinate + server + (dev) web
```

`pnpm serve` wraps the process in `caffeinate -dimsu` on macOS so the lid/sleep settings do not
interrupt play. The UI shows a persistent "GM offline" banner to players if the host stops
responding, and resyncs automatically on return.

## 7. Pre-session checklist

- [ ] `pnpm preflight` — all green (DNS points here, cert valid > 7 days, TURN reachable)
- [ ] `pnpm backup` from last session exists
- [ ] Laptop on power, `caffeinate` active, Wi-Fi/Ethernet stable
- [ ] Ports 80/443/3478/5349 + relay range still forwarded (router reboots forget)
- [ ] Invite link opens on your phone **over mobile data**, not Wi-Fi
- [ ] Audio devices / Discord set up (voice is out of scope)
- [ ] `DATA_DIR` has ≥ 5 GB free

## 8. Backups

`pnpm backup` writes `backups/<timestamp>/` containing:

- `vtt.db` produced via SQLite online backup (safe while running, WAL-checkpointed),
- `uploads/` (hard-linked where possible, so it is cheap),
- `manifest.json` with app version, schema migration id, asset count.

Retention: last 14 nightly + all pre-session. Restore = stop app, put `vtt.db` and `uploads/`
back, `pnpm db:migrate`, start. Drill the restore once before you need it.

## 9. Troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| Players get "not secure" / no join | Cert not issued, port 80 blocked | `pnpm preflight`; check Caddy logs; verify DNS A record |
| Page loads, socket never connects | Proxy not passing upgrade | Caddy `reverse_proxy` only; remove any extra `handle` that strips headers |
| Socket connects then drops every ~60 s | Idle timeout at router/ISP | Caddy keeps WSS alive; check router ALG/firewall |
| Screen share black or fails | UDP blocked / TURN down | Verify 3478, relay range; test `/api/turn` creds; try TURN/TLS 5349 |
| Screen share works for some, not others | Symmetric NAT on one side | TURN is mandatory for those peers; confirm relay range |
| GM's bar says a player "cannot connect" | Their network blocks UDP and TURN is not configured or not reachable | Configure `TURN_HOST`/`TURN_SECRET` (§5) and forward 3478/5349 + relay range; meanwhile share the map as an image |
| Share works on the LAN, not for remote players | No TURN: the app uses no public STUN servers by design | Set up coturn (§4–5); `curl -s https://<host>/api/turn` with a member token should return `enabled: true` |
| Everything freezes at random | Laptop sleep | `caffeinate`, disable "sleep on battery", check `pmset -g` |
| iPad tab reloads during play | Texture memory | Use tiled maps, cap DPR, reduce simultaneous lights |
| Players see stale tokens after wake | Missed snapshots | Client auto-resyncs on `rev` gap; reload to force |
| DB grows unexpectedly | Chat/roll history | Add retention job in Phase 9; not a v1 concern |

## 10. Security posture

- Only 443/tcp and TURN ports are public.
- Invite links: 128-bit codes, hashed at rest, 24 h TTL default, usage-capped, revocable.
- Players cannot upload files or create assets.
- All socket payloads validated with Zod; ownership checked server-side (never trust the client).
- Rate limits: HTTP 300 req/min/IP overall; joins 10/min/IP (invite preview 30/min);
  uploads 20/min. Per socket: 120 mutations per 10 s, 50 ephemeral events (drag preview,
  cursor, measure) per second, 10 resyncs per 10 s.
- No third-party scripts, fonts, or analytics. CSP allows `self` plus `blob:` for workers.
- GM password: scrypt (OWASP parameters); consider TOTP in Phase 9.
