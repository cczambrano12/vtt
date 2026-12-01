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
> peer. Hosting is scripted: `pnpm public` puts the table online through a Cloudflare quick
> tunnel, `pnpm preflight` proves the tunnel, public URL and STUN work before a session, and backups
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
- **Draw a map** — create a scene as a *drawn map* and carve it out of black rock (`D`): squares
  snap to the grid, circles are a free brush with a radius slider (`[` `]`), and Fill puts rock back
  for columns and walls (Shift for one stroke). Shapes that touch merge, and their contour is walls
  straight away. Undo/redo, touch, live for the players. Square grids only.
- **Switch scenes** — from the table's panel (or the campaign page) the GM takes everyone to another
  map, live: same invite, chat and rolls. Each scene keeps its own tokens, HP, conditions and combat.
- **Erase darkness** — GM tool (`E`): wipe the darkness off any part of a map with a brush or a
  rectangle, and paint it back (`Shift`). Saved with the scene.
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
- **ICE servers** — `/api/turn` returns the STUN servers (`STUN_URLS`), plus short-lived HMAC
  TURN credentials when a TURN server is configured.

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

To let players join over the internet, see [Going public](#going-public) below.

## Going public

`pnpm public` puts the table on the internet from your Mac using a free
[Cloudflare quick tunnel](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/do-more-with-tunnels/trycloudflare/).
You don't need an account, a domain or any router settings. Players just open the link.
[Doc 05](docs/05-hosting-runbook.md) explains what it sets up and why.

**One thing to know:** the address (like `https://brave-otter-sky-lamp.trycloudflare.com`) is
random and **changes every time the tunnel starts**: when you run `pnpm public`, when the Mac
restarts, or if the tunnel crashes. The app always shows invite links with the current address,
but links you already sent stop working, so send fresh ones after a restart.

### Before you start (once)

1. **Check your tools.** You need Homebrew, Node 24 or newer, and pnpm. If one is missing, run
   `brew install node@24 pnpm`. The script installs `cloudflared` (the tunnel program) for you.

   ```bash
   brew --version
   node -v      # must say v24 or higher
   pnpm -v
   ```

2. **Stop any dev server.** If `pnpm dev` is running, press Ctrl-C. The script won't start if
   port 3000 is already in use.

### Going public

3. **Run the script.**

   ```bash
   pnpm public
   ```

   Your dev `.env` is saved as `.env.dev`, so nothing is lost. There's nothing to answer: the
   script installs, builds, starts the app and the tunnel, then runs `pnpm preflight`. If
   everything works, it ends with your address:

   ```
   ✓ The table is public at https://brave-otter-sky-lamp.trycloudflare.com
   ```

4. **Test from outside your home.** Turn **Wi‑Fi off** on your phone so it uses mobile data,
   then open that address.
5. **Invite your players.** Create or copy the invite links in the app and send them.

### Each game night

```bash
pnpm public status               # shows the current address
pnpm backup --kind pre-session   # a backup that is never deleted automatically
pnpm preflight                   # every line should show ✓
```

If the Mac restarted since you sent the invites, the address has changed: copy the invite links
from the app again and resend them. Keep the laptop plugged in and awake. The app and the tunnel
start by themselves when you log in.

### Other commands

| Command | What it does |
|---|---|
| `pnpm public status` | Shows what's running and the current public address |
| `pnpm public stop` | Stops the tunnel and the app and puts your dev `.env` back (your files and data stay) |
| `pnpm public --skip-build` | Turns it back on without rebuilding (with a new address) |

**To go back to local development:** run `pnpm public stop`, then `pnpm dev`. When you want to
go public again, run `pnpm public`. Your public settings are kept in `.env.public` in between,
so you stay signed in as GM.

### Limits of the quick tunnel

- **Campaign imports over 100 MB** fail through the tunnel (Cloudflare's upload limit). Import
  them locally instead: `pnpm public stop`, `pnpm dev`, import at <http://localhost:5173>, then
  `pnpm public`. Map uploads (up to 50 MB) work fine.
- **No uptime guarantee.** Cloudflare offers quick tunnels for testing. It's fine for a game
  night, but if the address stops answering, run `pnpm public --skip-build` for a new one.

### Screen share

The map, tokens, dice, chat and handouts all go through the tunnel and work for everyone.
Screen share is different: video goes straight from your browser to each player's. To find that
path, browsers use Cloudflare's free STUN server, which works on most home and mobile networks.
A player on a strict network (some offices, schools or mobile carriers) may see "ask the GM to
share the map as an image". Use a handout for them, or add a TURN server
([doc 05, §5](docs/05-hosting-runbook.md#5-screen-share-stun-and-optional-turn)).

### Coming from the old Caddy + DuckDNS setup?

Just run `pnpm public`. It stops Caddy, coturn and the DuckDNS updater, and keeps your `.env`'s
secrets. Afterwards:

- **Delete the port forwarding rules** you added on your router (80, 443, 3478, 5349,
  49160–49200). Nothing uses them any more.
- **Send new invite links.** Old ones point at the DuckDNS address.
- Optionally free some disk space with `brew uninstall caddy coturn`.

### If something goes wrong

- **"Quick tunnels do not start while … config.yml exists"**: you've used Cloudflare tunnels
  before. Rename that file (the message says where it is) and run `pnpm public` again.
- **"The tunnel gave no address within a minute"**: check your internet connection, look at
  `tail -n 30 logs/tunnel.log`, wait a minute and run `pnpm public --skip-build`.
- **Players say the link doesn't work**: the address probably changed. Run `pnpm public status`
  and send fresh invite links.
- **Screen share doesn't reach one player**: their network blocks direct connections. Show the
  map as a handout instead.
- **The app won't start**: look at the end of the log with `tail -n 50 logs/app.log`.

More symptoms and fixes: [doc 05, §9](docs/05-hosting-runbook.md#9-troubleshooting).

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
| `pnpm public` | Put the table on the internet in one go with a Cloudflare quick tunnel: install cloudflared, build, write `.env`, install the agents, start the app and the tunnel, run preflight (`status` / `stop` too) |
| `pnpm setup-host [--init]` | Write a production `.env` (random secret) and render the launchd agents (app, tunnel, backup) into `deploy/generated/` |
| `pnpm preflight [--local]` | Pre-session check: config, secrets, disk, DB, backups, tunnel, public URL identity, TLS, STUN (and TURN auth if configured) |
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
| [05 — Hosting runbook](docs/05-hosting-runbook.md) | Cloudflare quick tunnel, screen share (STUN/TURN), backups, troubleshooting |
| [06 — Devices & touch](docs/06-devices-and-touch.md) | Gestures, hit targets, iOS quirks, accessibility |
| [07 — Map drawing](docs/07-map-drawing-plan.md) | Drawn maps: geometry, protocol, decisions, measurements |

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
