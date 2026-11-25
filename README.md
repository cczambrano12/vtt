# VTT — a self-hosted virtual tabletop

Browser-based virtual tabletop for playing **Shadowdark** (and other systems) remotely.
The GM runs it on their own laptop; players join with a link. Shared maps, tokens, 3D dice,
dynamic shadows, and no cloud dependency.

> **Status: Phase 3 — map, grid and tokens.** A GM can set up an account, create campaigns and
> scenes, upload maps, start a live session and mint invite links. Players join by link and
> share a live table with a calibrated square or hex grid, draggable tokens with art and
> conditions, multi-select, a Shadowdark range measure, and touch gestures. Dice, walls and
> dynamic lighting arrive in Phases 4–6.

![GM canvas](docs/assets/phase3-gm.png)

| Player view | Invite screen |
|---|---|
| ![Player canvas](docs/assets/phase3-player.png) | ![Invite screen](docs/assets/phase1-join.png) |

## What works now

- **GM auth** — first-run setup, scrypt-hashed password, server-side sessions, httpOnly cookie,
  rate-limited login. Cookie survives a restart.
- **Campaigns and scenes** — create/rename/delete, per-campaign starter scene, ordering, grid
  calibration fields, ambient light.
- **Assets** — multipart upload (50 MB), `sharp` validation, WebP re-encode with EXIF stripped,
  256 px thumbnail, 2048 px preview, and 2048 px tiles for maps over 4096 px.
  Content-addressed on disk, authorised serving.
- **Sessions and invites** — one live table per campaign, 128-bit base64url codes stored as
  SHA-256 hashes plus an AES-256-GCM sealed copy for redisplay, TTL, usage caps, revocation.
- **Join flow** — public preview, name-only join, stable seat via a per-device `guestKey`,
  clear expired/revoked/full errors.
- **Live table** — Socket.IO room per session, snapshot + monotonic `rev` patches, presence and
  host status. GM drags anything; players drag only their own unlocked tokens. Optimistic local
  moves reconcile against the server patch; gaps trigger a resync.
- **Canvas map stage** — PixiJS map, grid and token layers with on-demand rendering. Square or
  pointy-top hex calibration is persisted on the scene; fit, zoom-at-cursor, pan and Space+drag
  all work on mouse and touch. Maps up to 6000 px load a 2048 px preview; DPR is capped at 2.
- **Tokens** — add from the sidebar with kind, art or initials, size preset, z-order, lock and
  owner; drag snaps to the cell centre; conditions show as glyphs on the token.
- **Selection and menus** — click, shift-click and marquee multi-select, a token panel for the
  current selection, right-click or long-press context menu, keyboard Escape.
- **Measure** — drag a ruler to read feet plus the Shadowdark close/near/far band.
- **Survives a refresh** — `rev`, calibration and all token state live in SQLite; reconnect
  reloads a snapshot and the same seat. Ending a session (or starting a new one) kicks every
  socket.
- **TURN credentials** — `/api/turn` returns short-lived HMAC credentials when configured.

The table is a PixiJS canvas (`apps/web/src/table/stage.ts`) with React chrome around it. One
change renders one frame, the grid is cached world geometry rather than a per-pan redraw, and
100 tokens measure about 1 ms per frame on an M1 Pro. The initial bundle is ~230 KB gzip.

## Quickstart

```bash
pnpm install
cp .env.example .env        # then set SESSION_SECRET (openssl rand -base64 48)
pnpm dev
```

- Web app: <http://localhost:5173>
- API: <http://localhost:3000/api/health>

Run the pre-flight check before a real session:

```bash
pnpm preflight
```

## Scripts

| Command | What it does |
|---|---|
| `pnpm dev` | Server (`:3000`) + Vite web (`:5173`) in watch mode |
| `pnpm build` | Build the web app into `apps/web/dist` |
| `pnpm start` | Start the server (serves `apps/web/dist` if present) |
| `pnpm serve` | Build if needed, then run the server under `caffeinate` (macOS) |
| `pnpm test` | Vitest across packages |
| `pnpm e2e` | Two-browser Playwright acceptance run (build first) |
| `pnpm typecheck` | `tsc --noEmit` across packages |
| `pnpm db:generate` | Generate SQL migrations from the Drizzle schema |
| `pnpm db:migrate` | Apply pending migrations |
| `pnpm preflight` | Check node, disk, local API, public URL, TLS expiry |
| `pnpm backup` | SQLite online backup + uploads into `backups/<timestamp>` |

## Documentation

| Doc | Contents |
|---|---|
| [01 — Requirements](docs/01-requirements.md) | Functional/non-functional requirements, decisions log, glossary |
| [02 — Stack & architecture](docs/02-architecture.md) | Stack choices, rejected alternatives, sync protocol, lighting design |
| [03 — Data model](docs/03-data-model.md) | Tables, invariants, wire contracts, asset pipeline |
| [04 — Implementation plan](docs/04-implementation-plan.md) | Phases, file lists, acceptance criteria, risks |
| [05 — Hosting runbook](docs/05-hosting-runbook.md) | Ports, Caddy, coturn, backups, troubleshooting |
| [06 — Devices & touch](docs/06-devices-and-touch.md) | Gestures, hit targets, iOS quirks, accessibility |

## Layout

```
vtt/
├─ apps/server        Fastify + Socket.IO + SQLite
├─ apps/web           React + PixiJS canvas
├─ packages/shared    Zod entities/events, grid math, system definitions
├─ docs/              Requirements through runbooks
└─ scripts/           preflight, serve, backup, e2e
```

## Core principles

1. **Local-first.** The host owns the database and the files. No accounts, no telemetry.
2. **One shared truth.** State syncs as small JSON patches with a monotonic `rev`.
3. **Server decides, clients render.** Dice results and permissions are authoritative;
   shadows and animations are computed locally from the same inputs.
4. **Survives a laptop.** Every mutation persists immediately; reconnect resyncs from a snapshot.
5. **Touch is a first-class input.** Pointer events only, pinch/pan from day one.
