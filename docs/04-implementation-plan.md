# 04 — Implementation Plan

Estimates assume **one developer, part-time (≈ 4–5 focused hours/day)**. Full-time roughly
halves them. The order is chosen so the riskiest assumptions are tested earliest and every
phase ends in something demoable.

```
Phase 0  Foundation ................. 3 d   ← scaffolded, running
Phase 1  Identity, campaigns, assets . 6 d
Phase 2  Realtime session ........... 6 d   ← walking skeleton complete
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

## Phase 1 — Identity, campaigns, assets (6 days)

**Goal:** a GM can log in, create a campaign and scene, upload a map, start a session, and mint
an invite link.

Build order:

1. `auth/gm.ts` — argon2id, cookie session, `requireGm` preHandler.
2. `http/campaigns.ts`, `http/scenes.ts` — CRUD + ordering.
3. `storage/files.ts` + `http/assets.ts` — upload, hash, re-encode, thumbnails, tiles, authz serving.
4. `auth/invite.ts` — HMAC/random codes, hashed storage, TTL, usage caps, revocation.
5. `http/sessions.ts` + `http/turn.ts` — session creation, join by code, ephemeral TURN creds.
6. Web: `Home`, `Campaign`, `Join` pages, join dialog, invite copy button.
7. Rate limits + security headers (`@fastify/helmet`, `@fastify/rate-limit`).

**Acceptance**

- Wrong password is rate-limited; cookie survives restart.
- Map upload of a 30 MB PNG succeeds, produces thumb + tiles, renders in the scene editor.
- Invite works on a phone over mobile data; expired/revoked invites give clear errors.
- Player refresh rejoins the same member row (no duplicate).

## Phase 2 — Realtime session (6 days)

**Goal:** two browsers on one scene see every token move, with reconnect and persistence.

Build order:

1. `realtime/io.ts` — auth middleware (cookie or member token), `TRUST_PROXY`, per-socket limits.
2. `realtime/rooms.ts` — `SessionRoom` class: state load, `rev`, membership, host presence.
3. `realtime/intents.ts` — Zod-validated handlers + permission matrix from §3 of doc 03.
4. `realtime/persist.ts` — debounce 500 ms, flush on exit, transactional writes.
5. Web `store/session.ts` + `app/socket.ts` — snapshot/patch reducer, rev-gap detection, backoff.
6. Ephemeral channel: drag preview, cursors (throttled 30/s, dropped when stale).
7. Playwright: two contexts, shared invite, move asserts.

**Acceptance**

- Token move round-trip < 150 ms on LAN.
- Killing the server mid-drag and restarting converges both clients with no duplicates.
- Refreshing during a drag never leaves a token floating or duplicated.
- Player attempting to move a monster gets `error` and no patch.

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
