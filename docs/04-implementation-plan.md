# 04 — Implementation Plan

Estimates assume **one developer, part-time (≈ 4–5 focused hours/day)**. Full-time roughly
halves them. The order is chosen so the riskiest assumptions are tested earliest and every
phase ends in something demoable.

```
Phase 0  Foundation ................. 3 d   ← scaffolded, running
Phase 1  Identity, campaigns, assets . 6 d   ← complete
Phase 2  Realtime session ........... 6 d   ← complete
Phase 3  Map, grid, tokens .......... 8 d   ← complete
Phase 4  Walls, doors, table control . 6 d   ← next
Phase 5  Lighting & shadows ......... 9 d   ← schedule risk
Phase 6  Dice ....................... 4 d
Phase 7  Screen share ............... 4 d
Phase 8  Hosting & hardening ........ 3 d
Phase 9  Polish ..................... ongoing
                                   ≈ 49 d (≈ 10 weeks)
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
| `apps/web/src/canvas/{Stage,input,coords}.ts` | Pixi app, pan/zoom/pinch, demo token (demo retired after Phase 3; `coords.ts` remains) |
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
| `apps/web/src/table/{TableStage,stage}.ts` | map, grid, tokens, pointer drag with ephemeral previews |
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

## Phase 3 — Map, grid, tokens (8 days) ✅ complete

**Goal:** the table feels like a map, not a form: a calibrated grid, draggable tokens with art,
selection and a measurement tool, on mouse and touch.

Deliverables:

| Path | Purpose |
|---|---|
| `packages/shared/src/grid.ts` | square/pointy-top-hex math, snapping, feet and Shadowdark range bands |
| `apps/web/src/table/stage.ts` | the Pixi stage: map, cached grid, token views, HUD, one pointer state machine |
| `apps/web/src/table/TableStage.tsx` | React↔engine bridge; subscribes to the drag-preview bus |
| `apps/web/src/table/token-visuals.ts` | initials, kind colours, condition glyphs, size presets, radius |
| `apps/web/src/table/{Toolbar,MeasureHud,ContextMenu,Sidebar}.tsx` | tool strip, measure readout, menu, token/grid panel |
| `apps/web/src/table/{debug,preview}.ts` | opt-in `?debug=1` bridge; module-level preview bus |
| `apps/web/src/canvas/coords.ts` | camera maths, fit/clamp, zoom-at-cursor, `MIN_SCALE` for large maps |
| `apps/server/src/http/scenes.ts` | scene calibration validation, broadcast and persistence |
| `apps/server/src/realtime/registry.ts` | close/kick helper used when a scene or session disappears |
| `apps/server/test/phase3.test.ts` | grid patch broadcast + delete/kick server tests |
| `apps/web/test/{camera,token-visuals}.test.ts` | camera bounds and token visual helpers |
| `scripts/e2e.ts` | canvas acceptance run (see below) |

**Acceptance** — verified by `pnpm e2e` (Chromium, production build, throwaway data dir, Metal
ANGLE in headless mode):

- A generated 6000×3500 map uploads, gets a 2048 px preview, and fills the stage; the player
  receives the same map and calibration.
- Fit, wheel/button zoom, empty-space pan, and Space+drag pan leave token positions untouched.
- Token drag snaps to the cell centre and is visible to the other browser; a player drags only
  their owned token and cannot move a locked one.
- Right-click and long-press both open the token menu; lock/unlock, poison, shift-click and
  marquee selection all round-trip through the server.
- A 30 ft drag reads `30 ft · near`; hex calibration (pointy-top, 120 px) persists across a GM
  reload and is seen by the player.
- 100 extra tokens render at **0.4–1.1 ms/frame** (GPU bench, includes `gl.finish()`), a
  moving-camera sample holds **59–60 fps**, and token textures stay far under the 96-texture
  budget.
- Zero console errors in both browsers; `pnpm typecheck`, `pnpm test` (76 tests) and `pnpm build`
  are green.

![GM canvas](assets/phase3-gm.png)

| Player view | GM view |
|---|---|
| ![Player canvas](assets/phase3-player.png) | ![GM canvas](assets/phase3-gm.png) |

### Phase 3 build notes

- **On-demand rendering.** The Pixi ticker is stopped. A change schedules exactly one `rAF`, and
  the frame-rate sample only counts consecutive renders, so an idle table costs nothing and the
  FPS number is honest.
- **The grid is world geometry, not a per-pan redraw.** It is cached by a signature (scene size,
  grid type/size/offset, visibility, zoom bucket). Redrawing thousands of hex edges on every pan
  frame was the first performance bug found by the 100-token run.
- **One pointer path.** Mouse, pen and touch share the same state machine: 4 px drag threshold,
  480 ms long-press, two-pointer pinch, Space+drag pan, Shift marquee. Hit testing uses a
  ≥ 24 screen-pixel radius so a finger can grab a small token.
- **Drag previews bypass React.** Local and remote previews travel on a tiny module bus, so a
  30 Hz pointer stream never re-renders the sidebar or the table shell.
- **Big maps stay inside GPU limits.** Maps over 4096 px load the 2048 px preview, DPR is capped
  at 2, and the token-art texture cache is bounded at 96 with least-recently-used pruning.
- **Context menu owns Escape.** Its key listener is capture-phase and runs before the stage's
  handler, so dismissing the menu does not also clear the selection.
- **Scene calibration is a normal patch.** The server validates the grid, persists it, and
  broadcasts one patch op; clients apply it through the same `rev + 1` reducer as tokens. A
  resized scene refits the camera, a grid-only change does not move it.
- **Presence of the debug bridge is opt-in.** The E2E run drives real mouse and keyboard events;
  `?debug=1` only exposes addressing (token centres, camera, benches) that a canvas cannot give
  the DOM. Headless SwiftShader ran the same scene at ~10 fps; the default ANGLE/Metal headless
  renderer reaches 60 fps, so the perf assertion measures the renderer directly.


## Review after Phase 3 (2026-11-24)

A pass over Phases 0–3 before starting the editor and lighting work. Everything was green
going in (typecheck, 76 tests, `pnpm e2e`); the fixes below are small and keep it green
(77 tests, E2E passing).

**Fixed**

- **Commit atomicity.** `SessionRoom.commit` wrote the rows in one transaction and
  `sessions.rev` in a second statement, and never touched `scenes.updated_at` for token, wall or
  light ops. The rows, the new `rev` and `scenes.updated_at` now go in one transaction, as
  doc 02 §3 rule 6 always claimed.
- **Resync ping-pong under rate limiting.** Every `error` made the client send `session:join`,
  and `session:join` shared the mutation budget. A client over the limit got `rate_limited`,
  asked for a snapshot, got `rate_limited` again, and so on until the window reset. Resync now
  has its own server budget (10 per 10 s), and the client keeps at most one snapshot request in
  flight (cleared by the snapshot, a reconnect, or a 3 s timeout).
- **Cross-scene upsert.** `wall:save` / `light:save` accepted any client id and upserted it, so
  an id from another scene would rewrite that scene's row. Client ids must now match the server
  format (`wal_…` / `lit_…`, 20 hex) and be either new or already in this scene. Phase 4 undo/redo
  relies on client-chosen ids, so this had to be correct first.
- **Canvas re-rendered on every cursor move.** `Table.tsx` built `Object.values(tokens)` on each
  render, and cursor readouts re-render the table ~12×/s, so the stage re-ran `setTokens` and
  drew a frame while the map sat still. The lists are memoised now, so the stage is back to
  rendering only on change.
- **Two-tap destructive actions.** Doc 06 §3 asks for a second tap on destructive GM actions;
  token removal was one tap. The sidebar buttons and the danger items in the context menu now arm
  on the first tap and run on the second (they disarm after 3 s). The `Del` key stays immediate
  on desktop.
- **Flaky presence test.** The host-offline assertion could catch the second player's own
  `host:status { online: true }`. It now waits for the offline event.
- **Dead code.** The Phase 0 demo stage (`canvas/{Stage.tsx,input.ts,scene.ts}`) had been
  replaced by `table/stage.ts` and nothing imported it. Removed; `canvas/coords.ts` stays.

**Gaps carried forward** (in the phases below, not fixed now)

| Gap | Source | Lands in |
|---|---|---|
| GM cannot kick or ban a single member (only end the session or revoke invites) | FR-3 acceptance | Phase 4 |
| Double-tap to fit and two-finger tap for the menu are not implemented | doc 06 §2 | Phase 4 (input work) |
| `W`, `T`, `L`, `R` shortcuts not implemented (`M`, `G`, `0`/`F`, `+`/`-`, `Esc`, `Del` are) | doc 06 §7 | Phases 4–6, with their tools |
| Players can patch `tokens.light` with no radius or intensity cap | doc 03 tokens | Phase 5 |
| `rolls` has no unique `(session_id, request_id)` index, so idempotency is not enforced yet | FR-7 | Phase 6 |
| A multi-token drag sends N `token:move` intents, so it produces N revisions | doc 02 §3 | Phase 4 (batch intents) |
| Players receive every token, wall and light, so a determined player can read hidden monsters out of devtools | trust model | accepted for v1, see Risks |

## Phase 4 — Walls, doors, and table control (6 days)

**Goal:** the GM draws a dungeon's walls and doors over the map quickly and precisely, and the
geometry is stored in a form the Phase 5 lighting can use as-is.

Groundwork (day 1):

- **Split `table/stage.ts`** (≈ 1,750 lines) before adding a fourth layer: camera and render
  loop, input state machine, token layer, grid layer, HUD. A wall layer and a lighting layer then
  each get their own module.
- **Shared geometry module** `packages/shared/src/geometry/` with segment intersection,
  point-to-segment distance, polyline→segments expansion, and golden-fixture tests. The server
  needs it for `blocksMove` and the client needs it for snapping and, in Phase 5, visibility.
- **Batch intents.** `walls:batch { put: WallCreate[], del: string[] }` and
  `token:moveMany { moves[] }`, each committing one patch with one `rev`. Merge, split, undo and
  group drags then show up on other screens as one change, not a run of intermediate states.

Editor:

- GM-only wall tool (`W`): click to chain polyline points, double-click or `Enter` to finish,
  `Esc` to cancel. Snap to grid vertex, cell centre, and existing wall endpoints (screen-space
  radius, larger on `pointer: coarse`).
- Wall kinds `wall | door | window | oneWay` with a visual style each; per-wall `blocksLight` /
  `blocksMove` in a small panel.
- Select, move and delete vertices; split a segment by inserting a vertex; delete a whole
  stroke (two-tap).
- Undo/redo for the GM's own wall edits, local history built on client-chosen `wal_` ids and
  `walls:batch`.
- Door toggle: the GM taps a door; a short arc animation (skipped under reduced motion), then a
  normal patch. Whether players can open doors near their own token is left as a config flag,
  off by default.
- Debug overlay (`?debug=1`): segment set, endpoints, normals.
- **Movement blocking:** a player's `token:move` that crosses a `blocksMove` segment (closed
  doors included) is rejected server-side, using the shared geometry. The GM is never blocked.

Table control (carried over from FR-3):

- GM kicks a member from the roster (two-tap). The member row is marked `banned_at`, their
  sockets get `kicked`, and their member token and `guestKey` stop working for that session.
- Double-tap empty map to fit; two-finger tap opens the context menu.

**Acceptance:** a 200-segment dungeon drawn in under 10 minutes; doors visibly swing and the
change appears on the player's screen as one patch; undo/redo round-trips through the server;
a player cannot drag through a closed door; a kicked player cannot rejoin with the same link
and device; the occluder set survives reload byte-for-byte.

## Phase 5 — Lighting & shadows (9 days) ⚠ highest risk

- `packages/shared/src/geometry/visibility.ts`: a pure, unit-tested visibility polygon (golden
  fixtures), built on the Phase 4 geometry. Rendering lives in `apps/web/src/table/lighting/`.
- Spatial index for segments; per-light polygon cache with dirty tracking (a door toggle or wall
  edit dirties only the lights whose radius touches it).
- Per-light render texture + falloff shader; darkness compositing; blur pass.
- Ambient darkness, `ambient_light` from the scene, GM alpha mode (`L` toggles the player
  preview for the GM).
- Token-attached lights (radius/colour/intensity in the token panel). Server caps the radius
  (e.g. 12 cells) and the intensity for player patches.
- **Fits render-on-demand.** Lighting recomputes on state change, not per frame. During a drag
  only the dragged token's light is recomputed, at preview rate, and the full set settles on the
  committed patch.
- Door-driven recompute; lighting debug view; perf instrumentation added to the existing
  `?debug=1` bench so the E2E run can assert the 12-light budget the way it asserts 100 tokens.
- Shader/rendering tests are manual; geometry tests are automated.

**Acceptance:** player view identical across 3 devices; door toggle updates visibility within
one frame budget; 12 lights at 60 fps desktop and ≥ 40 fps iPad; GM sees a dimmed map, players
see black; a lost WebGL context rebuilds the light textures.

**Fallback if the schedule slips:** ship wall-clipped circular lights (per-segment
intersection without a full polygon) and treat the polygon upgrade as a follow-up. Visually
close, much simpler.

## Phase 6 — Dice (4 days)

- Migration: unique index on `rolls(session_id, request_id)`; `roll:request` handler that returns
  the stored roll when the same `requestId` comes back after a reconnect.
- Formula parser in `@vtt/shared` (`NdM`, `+/-k`, `kh`/`kl` for advantage), shared by the roll
  dialog and the server, with a cap on dice per roll.
- Server-authoritative roll (`crypto.randomInt`), `roll:result` broadcast with per-die faces;
  secret rolls go to the GM only, not to every socket in the room.
- Lazy-loaded dice module, self-hosted assets, theme picker in member settings (`dice_theme`
  already exists on `members`).
- Cosmetic tumble + `settleToFace()` on every client; result card in a roll log. The snapshot
  gains the last N rolls so a refreshed client sees recent history.
- Advantage/disadvantage from the Shadowdark module; `R` opens the roll dialog.
- Touch: tap-to-roll, no hover; audio behind first gesture.

**Acceptance:** five clients show identical numbers for 100 consecutive rolls; spectator sees the
roller's theme; a roll during a reconnect resolves exactly once (idempotency key); a secret roll
never reaches a player socket; the initial bundle stays under 350 KB gzip.

## Phase 7 — Screen share (4 days)

- `getDisplayMedia` + per-player `RTCPeerConnection`, signalling over the session socket
  (new relayed, non-persisted events `rtc:offer|answer|ice`, GM↔one member only).
- `/api/turn` ephemeral credentials (already implemented); `iceServers` injection;
  connection-state UI.
- Low-fps/high-detail constraints; pause/resume; stop broadcast on disconnect.
- Fallback UX when UDP is blocked: "share this map as an image instead".

**Acceptance:** 720p @ 8 fps visible to 5 players with GM upload < 6 Mbps; survives a player
reconnect without restarting the share.

## Phase 8 — Hosting & hardening (3 days)

- `Caddyfile`, `turnserver.conf`, launchd plists, DuckDNS notes (doc 05).
- `scripts/preflight.ts` full version: DNS/443/cert/STUN/TURN checks.
- Backups (`scripts/backup.ts`), restore drill, retention.
- Rate-limit review (doc 05 §10 lists the current values), CSP, dependency audit, secret handling.
- Run `pnpm e2e` in CI (it currently runs locally only; needs a Chromium in the runner).
- Runbook dry run: fresh laptop → playable in 20 minutes.

## Phase 9 — Polish (ongoing)

Initiative tracker, handouts, fog "explored" memory, campaign export/import (zip), session recap
log, token HP bars, door sounds, chat (the `chat_messages` table is already there), code-split
the Pixi bundle further, TOTP for the GM login.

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
| `table/stage.ts` grows past maintainable | High | Medium | Split into layer/input modules at the start of Phase 4 |
| Players read hidden state from devtools | Low | Low | Accepted for v1 (friends at a table); server-side visibility filtering would be a v2 change |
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
