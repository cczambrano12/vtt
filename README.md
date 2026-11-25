# VTT — a self-hosted virtual tabletop

Browser-based virtual tabletop for playing **Shadowdark** (and other systems) remotely.
The GM runs it on their own laptop; players join with a link. Shared maps, tokens, 3D dice,
dynamic shadows, and no cloud dependency.

> **Status: Phase 9 — polish.** v1 is complete and hardened; this pass added table play
> (initiative, HP, chat, handouts), campaign export/import, server-side fog and GM two-factor
> sign-in. A GM can set up an account, create campaigns and
> scenes, upload maps, start a live session and mint invite links. Players join by link and share
> a live table with a calibrated grid, draggable tokens, a Shadowdark range measure and touch
> gestures. The GM draws walls and doors; the map starts dark, torches and fixed lights reveal
> it, walls and closed doors cast shadows, and players see black outside the light while the GM
> sees a dimmed map. Everyone rolls 3D dice in their own colours, and every screen shows the same
> server-decided numbers. The GM can share a screen, window or tab with every player, peer to
> peer. Hosting is scripted: `pnpm setup-host` writes the Caddy, coturn and launchd configuration,
> `pnpm preflight` proves the public URL, certificate and TURN work before a session, and backups
> are verified by an automated restore drill.

| Player view (torch, door shadow) | GM view (dimmed) |
|---|---|
| ![Player canvas](docs/assets/phase5-player.png) | ![GM canvas](docs/assets/phase5-gm.png) |

| Dice | GM drawing walls |
|---|---|
| ![Dice](docs/assets/phase6-dice.png) | ![GM drawing walls](docs/assets/phase4-gm.png) |

| Player watching the GM's screen | GM sharing |
|---|---|
| ![Screen share](docs/assets/phase7-share.png) | ![GM sharing](docs/assets/phase7-gm.png) |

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
- **Walls and doors** — GM wall tool (`W`): tap to chain points, snapped to the grid and to
  existing walls (Alt for free placement); finish with double-tap, Enter or the panel; tap the
  first point to close a room. Select a stroke to drag its vertices, insert points, split it,
  change its kind or delete it. Undo/redo, and a debug overlay with segments and normals.
- **Doors block movement** — the GM taps a door's handle to open or close it, with a short
  swing. A player cannot drag a token through a closed door or wall (checked on the server).
  Players see doors and windows, not plain walls.
- **Dynamic lighting** — the map starts dark. Give a token a torch, lantern, candle or Light
  spell from its panel (players can light their own token, up to 60 ft), or place fixed lights
  with the light tool (`I`). Walls and closed doors cast shadows; opening a door lets the light
  through. Players see black outside the light and cannot see or select tokens in the dark; the
  GM sees a dimmed map and can press `L` to see exactly what players see. Ambient levels: dark,
  dim, twilight, day.
- **Dice** — a tray (`R` or the ⚄ button) with one-tap d4–d100, Shadowdark advantage and
  disadvantage, a modifier, and any formula (`2d6+1`, `4d6kh3`, `d%`). The server rolls with a
  CSPRNG; everyone sees the same 3D dice tumble and land on those numbers, in the roller's chosen
  theme, then a result card. GM-only secret rolls, a roll log, and a reconnect never doubles a
  roll. The 3D module loads on the first roll and unloads after the dice settle.
- **Screen share** — the GM shares a screen, window or tab (a PDF handout, a map in another app)
  with the ▣ button. Each player gets a peer-to-peer stream tuned for detail (≤ 10 fps, capped
  per viewer: five players cost the GM well under 1 Mbps for static content). Pause freezes
  the picture, a reconnecting player gets it back on their own, and anyone whose network blocks
  it is told to ask for the map as an image instead. Tablets can watch; sharing needs a desktop.
- **Combat** — Shadowdark initiative: the GM starts a fight for the selected tokens, players roll
  d20 + DEX for their own character, the GM rolls once for all foes; turns, rounds, "end my turn",
  and a ring on whoever is acting. HP bars (players never see a monster's HP).
- **Log and recap** — chat with whispers to the GM, interleaved with every roll; one click gives
  the GM a Markdown recap of the session.
- **Handouts** — show an image to every player; late joiners get it too.
- **Campaign export/import** — a `.vtt.zip` with scenes, maps, tokens, walls and lights, to move
  or share a campaign.
- **Server-side fog** — players are never sent tokens they cannot see.
- **Two-factor sign-in** — optional TOTP for the GM, with recovery codes.
- **Spanish and English** — the app opens in Spanish; an ES/EN switch in the header and the table
  bar changes it instantly and is remembered on the device.
- **Table control** — GM roster with a two-tap kick; a kicked device cannot rejoin the session.
  Double-tap fits the map; a two-finger tap opens the menu on touch screens.
- **Survives a refresh** — `rev`, calibration and all token state live in SQLite; reconnect
  reloads a snapshot and the same seat. Ending a session (or starting a new one) kicks every
  socket.
- **TURN credentials** — `/api/turn` returns short-lived HMAC credentials when configured.

The table is a PixiJS canvas (`apps/web/src/table/`) with React chrome around it: a stage that
routes input, one module per layer (map, grid, walls, tokens), a HUD, and a wall editor with
no Pixi in it, and a lightmap layer. One change renders one frame, grid and walls are cached
world geometry rather than a per-pan redraw, and shadow polygons are recomputed only when a light
or a nearby wall changes. 12 lights, 2000 wall segments and 100 tokens measure about 2.6 ms per
frame on an M1 Pro. Pages are code-split: first paint is ~98 KB gzip and the table route ~267 KB
(budget 350, enforced by `pnpm build`); the dice module with three.js is a separate ~133 KB chunk
loaded on the first roll.

## Quickstart

```bash
pnpm install
cp .env.example .env        # development defaults
pnpm dev
```

- Web app: <http://localhost:5173>
- API: <http://localhost:3000/api/health>

Hosting a real table on your laptop: follow [doc 05](docs/05-hosting-runbook.md) (about 20
minutes, mostly downloads), then before every session:

```bash
pnpm backup --kind pre-session && pnpm preflight && pnpm serve
```

## Scripts

| Command | What it does |
|---|---|
| `pnpm dev` | Server (`:3000`) + Vite web (`:5173`) in watch mode |
| `pnpm build` | Build the web app into `apps/web/dist` and check the first-paint bundle budget |
| `pnpm start` | Start the server (serves `apps/web/dist` if present) |
| `pnpm serve` | Build if needed, then run the server under `caffeinate` (macOS) |
| `pnpm test` | Vitest across packages |
| `pnpm e2e` | Browser acceptance run in production mode (build first). `E2E_QUICK=1` for the CI slice, `E2E_SKIP_PERF=1` without a GPU, `E2E_MIN_FPS=25` on battery |
| `pnpm typecheck` | `tsc --noEmit` across packages |
| `pnpm db:generate` | Generate SQL migrations from the Drizzle schema |
| `pnpm db:migrate` | Apply pending migrations |
| `pnpm public --host <name>` | Put the table on the internet in one go: install Caddy/coturn, build, write `.env`, install configs and agents, start everything, run preflight (`status` / `stop` too) |
| `pnpm setup-host --init --host <name>` | Write a production `.env` (random secrets) and render Caddy, coturn and launchd configs into `deploy/generated/` |
| `pnpm preflight [--local]` | Pre-session check: config, secrets, disk, DB, backups, DNS, public URL identity, TLS, STUN and TURN auth |
| `pnpm backup [--kind nightly\|pre-session\|manual]` | Integrity-checked online backup with hard-linked assets into `backups/` |
| `pnpm restore <name\|latest>` | Restore a backup (current data is moved aside, never deleted) |
| `pnpm drill` | Automated restore drill against a real server in a throwaway directory |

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
