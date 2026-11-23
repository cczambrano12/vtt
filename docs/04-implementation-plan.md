# 04 — Implementation Plan

Estimates assume **one developer, part-time (≈ 4–5 focused hours/day)**. Full-time roughly
halves them. The order is chosen so the riskiest assumptions are tested earliest and every
phase ends in something demoable.

```
Phase 0  Foundation ................. 3 d   ← scaffolded, running
Phase 1  Identity, campaigns, assets . 6 d   ← complete
Phase 2  Realtime session ........... 6 d   ← complete
Phase 3  Map, grid, tokens .......... 8 d
Phase 4  Walls & doors editor ....... 5 d
Phase 5  Lighting & shadows ......... 9 d   ← schedule risk
Phase 6  Dice ....................... 4 d
Phase 7  Screen share ............... 4 d
Phase 8  Hosting & hardening ........ 3 d
Phase 9  Polish ..................... ongoing
                                   ≈ 48 d (≈ 10 weeks)
```

## Phase 0 — Foundation (3 days) ✅ scaffolded

**Goal:** `pnpm dev` runs a typed monorepo with a canvas, a health-checked API, and a shared
contract package.

Deliverables:

| Path | Purpose |
|---|---|
| `pnpm-workspace.yaml`, root `package.json`, `tsconfig.base.json`, `.nvmrc` | workspace + Node 24 pin |
| `packages/shared/src/{entities,events,system,grid,ids}.ts` | the contract layer |
| `packages/shared/src/systems/shadowdark.ts` | data-only system definition |
| `apps/server/src/{main,app,env}.ts` | boot, plugins, env validation |
| `apps/server/src/db/{client,schema,migrate}.ts` | SQLite + Drizzle + migrations |
| `apps/server/src/http/health.ts` | `/api/health` |
| `apps/server/src/realtime/io.ts` | Socket.IO wiring + `session:ping` |
| `apps/web/src/canvas/{Stage,input,coords}.ts` | Pixi app, pan/zoom/pinch, demo token |
| `apps/web/src/app/api.ts` | typed fetch client |
| `scripts/{preflight,serve}.ts` | pre-flight checks, `caffeinate` wrapper |
| `.github/workflows/ci.yml` | typecheck + tests + web build |

**Acceptance**

- `pnpm install && pnpm dev` → API on `:3000`, app on `:5173`.
- `/api/health` returns `{ ok: true, db: 'ok' }`.
- Canvas pans (mouse drag), zooms (wheel), pinch-zooms (trackpad/touch), and a demo token drags.
- `pnpm typecheck` and `pnpm test` are green.
- `pnpm preflight` reports node, data-dir, and API status.

### Phase 0 build notes (as scaffolded)

Versions actually installed: Fastify 5.12, Socket.IO 4.8, better-sqlite3 13.2 (SQLite 3.54),
Drizzle 0.45, Zod 4.6, React 19.3, PixiJS 8.23, Vite 8.3, Vitest 5.1, TypeScript 7.0.

Things worth knowing:

- **pnpm 12 gates lifecycle scripts** through `allowBuilds:` in `pnpm-workspace.yaml`
  (`better-sqlite3`, `esbuild`, `sharp` are approved). The older `onlyBuiltDependencies`
  key is migrated automatically on first approve.
- **`pnpm doctor` is taken** by pnpm's own built-in command, so the pre-flight script is
  `pnpm preflight` (`scripts/preflight.ts`).
- **Node 24 is pinned** in `.nvmrc`; the scaffold also runs on Node 26.13 because
  better-sqlite3 13 ships a prebuild for that ABI.
- **Production serving is wired**: `pnpm start` serves `apps/web/dist`, keeps `/api/*` JSON,
  and falls back to `index.html` for unknown paths, so deep links work later.
- **Rendering verified in headless Chromium**: grid, tokens, token drag, pan, wheel zoom,
  zero console errors. Bundle is 168 KB gzip before the dice module.
- Server code runs through `tsx` (no bundling step). That is deliberate for a single-host app;
  if a standalone build is ever needed, add `tsup` and keep the same entry point.

Verified: `pnpm install`, `pnpm typecheck`, `pnpm test` (8 tests), `pnpm build`, `pnpm db:migrate`,
`pnpm preflight`, `pnpm dev`, `pnpm start`.

## Phase 1 — Identity, campaigns, assets (6 days) ✅ complete

**Goal:** a GM can log in, create a campaign and scene, upload a map, start a session, and mint
an invite link.

Deliverables:

| Path | Purpose |
|---|---|
| `apps/server/src/lib/secretbox.ts` | AES-256-GCM sealing for re-displayable invite codes |
| `apps/server/src/auth/{password,session,member,invite}.ts` | scrypt hashing, cookie sessions, member tokens, invite codes |
| `apps/server/src/http/{auth,campaigns,scenes,assets,sessions,join,turn}.ts` | the Phase 1 HTTP surface |
| `apps/server/src/http/errors.ts` | typed `AppError` → `{ code, message }` responses |
| `apps/server/src/storage/files.ts` | WebP re-encode, hash, thumbnail, preview, tiles |
| `apps/server/src/db/mappers.ts` | row → shared-entity mapping |
| `apps/server/drizzle/0001…0003` | users/sessions/assets/invites schema, asset sharing |
| `apps/server/test/{helpers,phase1.test}.ts` | 22 integration tests against an isolated DB |
| `apps/web/src/app/{api,router}.tsx` | typed client, tiny history router |
| `apps/web/src/pages/{Home,Campaign,Join,Table}.tsx` | setup/login, GM console, invite landing, table |
| `apps/web/src/ui/common.tsx`, `styles.css` | shared controls and the dark table theme |

Build notes:

- **Password hashing is `scrypt`, not argon2id.** `node:crypto.scrypt` with OWASP parameters
  (`N=32768, r=8, p=1`, 16-byte salt, 64-byte key) keeps the install free of native
  dependencies while staying memory-hard. Hashes are stored as
  `scrypt$N$r$p$salt$key` and verified in constant time.
- **Login state is server-side.** The cookie holds 32 random bytes; the database stores only
  its SHA-256 in `auth_sessions`. Cookie is `httpOnly`, `SameSite=Lax`, `Secure` in production,
  and expires 30 days after login.
- **Invites are 128-bit base64url codes.** Lookup uses a SHA-256 hash; an AES-256-GCM sealed
  copy lets the GM see the link again. TTL, usage caps, and revocation are checked on every
  preview and join; joining again with the same `guestKey` reuses the member row and does not
  consume a use.
- **Assets are content-addressed but not unique per row.** The re-encoded WebP is stored at
  `data/uploads/<sha>.webp` with a 256 px thumb and a 2048 px preview; maps above 4096 px get
  2048 px tiles. `assets.sha256` lost its uniqueness constraint in migration `0003` so two
  uploads can legitimately point at one file.
- **One live session per campaign.** Starting a new session ends the previous one inside a
  transaction; ending a session invalidates its invites.
- **TURN is optional.** Without `TURN_HOST`/`TURN_SECRET`, `/api/turn` returns
  `{ enabled: false }`; with them it mints HMAC-SHA1 REST credentials after checking the GM
  cookie or a member token.
- **Rate limits** are global (300 req/min per IP; effectively off in test) and per-route on
  setup/login/join. Helmet's CSP is applied only in production so Vite's dev client works.

**Acceptance** — verified:

- Wrong password is rate-limited and returns `invalid_credentials`; the cookie survives a
  server restart because sessions live in SQLite.
- A map upload is validated by `sharp`, re-encoded, thumbnailed and (above 4096 px) tiled; the
  GM board renders it and the scene picks up its dimensions.
- Invite preview works unauthenticated; expired, revoked, and exhausted invites each return a
  distinct code with a human-readable message on the join screen.
- A player refresh rejoins the same `members` row (same id and display name) without consuming
  another use.
- Playwright end-to-end run in Chromium: setup → campaign → map upload → live session → GM
  table → invite preview → player join → reload, with **zero console errors**.
- `pnpm typecheck`, `pnpm test` (22 tests), and `pnpm build` are green.

## Phase 2 — Realtime session (6 days) ✅ complete

**Goal:** two browsers on one scene see every token move, with reconnect and persistence.

Deliverables:

| Path | Purpose |
|---|---|
| `apps/server/src/realtime/identity.ts` | socket auth: member token first, then GM cookie |
| `apps/server/src/realtime/room.ts` | `SessionRoom`: load, snapshot, commit, persist, GM member row |
| `apps/server/src/realtime/intents.ts` | Zod-validated handlers, permission matrix, rate budgets, ephemeral relay |
| `apps/server/src/realtime/registry.ts` | one room per live session; `closeSessionRoom` for end/replace |
| `apps/server/src/realtime/io.ts` | handshake middleware, snapshot/presence/host broadcasts, cleanup |
| `apps/server/src/http/sessions.ts` | ending/replacing a session closes its room and kicks sockets |
| `apps/server/drizzle/0004_*.sql` | persisted `sessions.rev` |
| `apps/web/src/store/table.ts` | client mirror, rev-gap reducer, optimistic moves, presence |
| `apps/web/src/app/socket.ts` | connection lifecycle, reconnect, resync, typed intents |
| `apps/web/src/table/Board.tsx` | map, grid, tokens, pointer drag with ephemeral previews |
| `apps/web/src/pages/Table.tsx` | table screen, presence, GM token tools, status and ended states |
| `apps/server/test/phase2.test.ts` | 14 realtime integration tests |
| `apps/web/test/table-store.test.ts` | 13 reducer/store tests |
| `scripts/e2e.ts` | two-browser Playwright acceptance run |

**Acceptance** — verified by `pnpm e2e` (Chromium, production build, throwaway data dir):

- Token move round-trip on localhost: **6–7 ms** (limit 150 ms).
- GM adds a token; the player sees it. GM drags; the player sees the move.
- Player reloads: same seat, same token position, `rev` preserved.
- Player moving a monster gets `error` and no patch (integration test).
- Server restart resumes at the persisted `sessions.rev`; reconnect resyncs from a snapshot.
- Zero console errors in both browsers.
- `pnpm typecheck`, `pnpm test` (55 tests) and `pnpm build` are green.

![GM table](assets/phase2-gm.png)

| Player view | Move applied |
|---|---|
| ![Player table](assets/phase2-player.png) | ![GM view](assets/phase2-gm.png) |

### Phase 2 build notes

- **Immediate persistence.** The original plan debounced writes by 500 ms. SQLite here is local
  and synchronous, and drag previews are ephemeral, so each committed patch is written in one
  transaction instead. No last-move loss, no flush timer.
- **`rev` is persisted** on `sessions.rev`, so a restart never rewinds clients that already saw
  later patches.
- **GM identity is a member row**, synthesised on connect (`role: 'gm'`, gold colour,
  `guest_key: gm_<userId>`), so presence, rolls and token ownership share one shape.
- **Member token wins over the GM cookie** during the socket handshake, so the GM can open a
  player link in a second tab without losing the host seat.
- **Resync is the only recovery path.** The client applies a patch only at `localRev + 1`;
  gaps, duplicates and malformed payloads trigger `session:join` for a fresh snapshot.
- **One live session per campaign.** Starting a new one ends the previous session and kicks its
  sockets with a `kicked` reason before disconnecting.

**Demo checkpoint (end of week 2): the walking skeleton.** Campaign → map → session → link →
two devices → synchronized tokens. Everything after this is additive.

## Phase 3 — Map, grid, tokens (8 days)

- Scene stage/layers: map, grid, tokens, overlays, UI.
- Grid calibration UI (offset, cell size, square/hex) persisted on the scene.
- Token CRUD with art, initials fallback, size presets, z-order, conditions row.
- Drag with optimistic update + server reconciliation; GM drags anything.
- Selection, multi-select (GM), context menu (right-click / long-press).
- Measurement tool (Shadowdark: close/near/far + feet).
- Touch: pinch-zoom, two-finger pan, hit radius ≥ 24 screen px, long-press menus.
- Performance: cap DPR at 2, texture budget guard, `webglcontextlost` recovery.

**Acceptance:** 60 fps desktop / ≥ 40 fps iPad with 100 tokens; a 6000 px map usable on iPad;
no accidental token drags when panning.

## Phase 4 — Walls & doors editor (5 days)

- GM-only drawing layer; click-to-chain polylines, snap to grid/vertex, undo/redo.
- Wall kinds: wall, door, window, one-way; per-wall `blocksLight` / `blocksMove`.
- Edit/move/delete vertices; merge/split strokes; visual style per kind.
- Door toggle (animated arc), persisted and broadcast.
- Debug overlay showing the segment set and normals.

**Acceptance:** a 200-segment dungeon drawn in under 10 minutes; doors visibly swing; the
occluder set survives reload byte-for-byte.

## Phase 5 — Lighting & shadows (9 days) ⚠ highest risk

- `canvas/lighting/visibility.ts` — pure, unit-tested visibility polygon (golden fixtures).
- Spatial index for segments; per-light caching and dirty tracking.
- Per-light render texture + falloff shader; darkness compositing; blur pass.
- Ambient darkness, `ambient_light` from the scene, GM alpha mode.
- Token-attached lights (radius/colour/intensity in token panel).
- Door-driven recompute; lighting debug view; perf instrumentation.
- Shader/rendering tests are manual; geometry tests are automated.

**Acceptance:** player view identical across 3 devices; door toggle updates visibility within
one frame budget; 12 lights at 60 fps desktop; GM sees a dimmed map, players see black.

**Fallback if the schedule slips:** ship wall-clipped circular lights (per-segment
intersection without a full polygon) and treat the polygon upgrade as a follow-up. Visually
close, much simpler.

## Phase 6 — Dice (4 days)

- Lazy-loaded dice module, self-hosted assets, theme picker in member settings.
- Server-authoritative roll (crypto RNG), `roll:result` broadcast with per-die faces.
- Cosmetic tumble + `settleToFace()` on every client; result card in the tray and chat.
- Advantage/disadvantage from the Shadowdark module; GM-only rolls.
- Touch: tap-to-roll, no hover; audio behind first gesture.

**Acceptance:** five clients show identical numbers for 100 consecutive rolls; spectator sees the
roller's theme; a roll during a reconnect resolves exactly once (idempotency key).

## Phase 7 — Screen share (4 days)

- `getDisplayMedia` + per-player `RTCPeerConnection`, signalling over the session socket.
- `/api/turn` ephemeral credentials; `iceServers` injection; connection-state UI.
- Low-fps/high-detail constraints; pause/resume; stop broadcast on disconnect.
- Fallback UX when UDP is blocked: "share this map as an image instead".

**Acceptance:** 720p @ 8 fps visible to 5 players with GM upload < 6 Mbps; survives a player
reconnect without restarting the share.

## Phase 8 — Hosting & hardening (3 days)

- `Caddyfile`, `turnserver.conf`, launchd plists, DuckDNS notes (doc 05).
- `scripts/preflight.ts` full version: DNS/443/cert/STUN/TURN checks.
- Backups (`scripts/backup.ts`), restore drill, retention.
- Rate-limit review, CSP, dependency audit, secret handling.
- Runbook dry run: fresh laptop → playable in 20 minutes.

## Phase 9 — Polish (ongoing)

Keyboard shortcuts, initiative tracker, handouts, fog "explored" memory, campaign export/import
(zip), session recap log, token HP bars, door sounds.

---

## First 10 working days

| Day | Deliverable |
|---|---|
| 1 | Monorepo, shared schemas, tsconfigs, CI green |
| 2 | DB schema, migrations, env validation, health endpoint |
| 3 | Vite + Pixi canvas, grid, pan/zoom/pinch |
| 4 | GM login, campaign/scene CRUD |
| 5 | Upload pipeline, thumbnails, tiles |
| 6 | Session creation, invites, join flow, TURN creds |
| 7 | Socket auth, rooms, snapshot |
| 8 | Patch protocol, persistence, reconnect |
| 9 | Token CRUD + permissions |
| 10 | Playwright two-browser suite + `preflight` |

## Test strategy

| Layer | Tool | What |
|---|---|---|
| Pure logic | Vitest | grid math, invite HMAC, patch reducer, visibility polygon |
| API | Vitest + `app.inject()` | auth, authz, uploads, invite expiry |
| Realtime | Vitest (fake sockets) | permission matrix, rev gaps, idempotent rolls |
| End-to-end | Playwright | two browsers, reconnect, kill/restart, touch emulation |
| Manual matrix | — | Chrome, Safari, iPad Safari, one Android tablet |

Rules: geometry gets golden fixtures; every bug fixed gets a regression test; the two-browser
Playwright test runs in CI (it catches the sync class of bug nothing else does).

## Risks

| Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|
| Lighting perf/complexity | Medium | High | Pure geometry core, dirty tracking, documented fallback |
| TURN on macOS / double NAT | Medium | Medium | Native coturn, preflight check, fallback to image share |
| Laptop sleep mid-session | High | Low | Eager persistence, `caffeinate`, offline banner |
| Scope creep (sheets, rules) | High | Medium | Explicit out-of-scope list, Shadowdark module stays data-only |
| iOS texture limits | Medium | Medium | Tiles, DPR cap, texture budget guard, context-loss recovery |
| Public endpoint abuse | Low | High | Invite TTL/limits, rate limits, loopback binding, no player uploads |
| Dice visual mismatch complaints | Low | Low | Numbers are authoritative; theme + settle make it read correctly |

## Definition of done (v1)

A group of six can play a 3-hour Shadowdark session: GM uploads a map, draws walls, lights the
party's torches, runs monsters in the dark, everyone sees the same board and the same dice, and
nothing is lost when the laptop lid closes and reopens.
