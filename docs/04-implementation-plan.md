# 04 — Implementation Plan

Estimates assume **one developer, part-time (≈ 4–5 focused hours/day)**. Full-time roughly
halves them. The order is chosen so the riskiest assumptions are tested earliest and every
phase ends in something demoable.

```
Phase 0  Foundation ................. 3 d   ← scaffolded, running
Phase 1  Identity, campaigns, assets . 6 d   ← complete
Phase 2  Realtime session ........... 6 d   ← complete
Phase 3  Map, grid, tokens .......... 8 d   ← complete
Phase 4  Walls, doors, table control . 6 d   ← complete
Phase 5  Lighting & shadows ......... 9 d   ← complete
Phase 6  Dice ....................... 4 d   ← complete
Phase 7  Screen share ............... 4 d   ← complete
Phase 8  Hosting & hardening ........ 3 d   ← complete
Phase 9  Polish ..................... ongoing   ← first pass complete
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
| GM cannot kick or ban a single member (only end the session or revoke invites) | FR-3 acceptance | ✅ Phase 4 |
| Double-tap to fit and two-finger tap for the menu are not implemented | doc 06 §2 | ✅ Phase 4 |
| `W`, `T`, `L`, `R` shortcuts not implemented (`M`, `G`, `0`/`F`, `+`/`-`, `Esc`, `Del` are) | doc 06 §7 | ✅ `W`/`T` Phase 4, `L` Phase 5, `R` Phase 6 |
| Players can patch `tokens.light` with no radius or intensity cap | doc 03 tokens | ✅ Phase 5 (60 ft cap) |
| `rolls` has no unique `(session_id, request_id)` index, so idempotency is not enforced yet | FR-7 | ✅ Phase 6 |
| A multi-token drag sends N `token:move` intents, so it produces N revisions | doc 02 §3 | ✅ Phase 4 (`token:moveMany`) |
| Players receive every token, wall and light, so a determined player can read hidden monsters out of devtools | trust model | accepted for v1, see Risks |

## Phase 4 — Walls, doors, and table control (6 days) ✅ complete

**Goal:** the GM draws a dungeon's walls and doors over the map quickly and precisely, and the
geometry is stored in a form the Phase 5 lighting can use as-is.

Deliverables:

| Path | Purpose |
|---|---|
| `packages/shared/src/geometry.ts` | segment intersection, closest point, polyline expansion, `firstBlockingWall`, `wallBlocksLight/Movement`, vertex insert/remove/split, `WALL_DEFAULTS` |
| `packages/shared/src/grid.ts` | `snapWallPoint`: half-cell steps on squares, corner-or-centre on hexes |
| `packages/shared/src/events.ts` | `walls:batch`, `token:moveMany`, `member:kick` |
| `apps/server/src/realtime/intents.ts` | movement blocking for players, batch commits, kick + ban |
| `apps/server/drizzle/0005_*.sql` | `members.banned_at` |
| `apps/server/src/{realtime/identity,http/join}.ts` | a banned seat is refused at the handshake and on rejoin |
| `apps/web/src/table/stage.ts` | camera, render loop, pointer state machine (routes to layers and the editor) |
| `apps/web/src/table/layers/{map,grid,tokens,walls}.ts` | one module per world layer, split out of the Phase 3 stage |
| `apps/web/src/table/hud.ts` | screen-space overlay: selection, measure, wall handles, door toggles, debug normals |
| `apps/web/src/table/walls/editor.ts` | Pixi-free wall editor: draft, snapping, hit testing, vertex edits, undo/redo |
| `apps/web/src/table/WallPanel.tsx` | kind, flags, finish/cancel, undo/redo, selected stroke, debug switch |
| `apps/web/src/table/Sidebar.tsx` | GM roster with two-tap kick |
| `apps/server/test/phase4.test.ts` | 6 tests: batches, door blocking, group moves, kick/ban |
| `apps/web/test/wall-editor.test.ts` | 14 editor tests against a simulated server echo |
| `packages/shared/src/geometry.test.ts` | 14 geometry golden cases, plus 3 wall-snap tests |
| `scripts/e2e.ts` | Phase 4 section driven by real mouse and keyboard input |

**Acceptance** — verified by `pnpm e2e` (Chromium, production build, throwaway data dir):

- A closed room is drawn by clicking four hex-snapped corners and the first one again; the
  stroke closes exactly on its first point.
- A door placed with Alt (free placement) and finished with Enter; undo removes it on the
  server, redo restores the same id, and the player receives it.
- The player drags their token at the closed door: the server refuses (`That door is closed.`),
  the toast stays visible, and the player's client snaps back. The GM taps the door handle, the
  player sees it open, and the same drag goes through.
- Double-click on empty map fits the view.
- The occluder set is identical, compared as sorted JSON, across a GM reload.
- The GM kicks a second player with two taps; their table closes with a reason, the other
  clients drop them from the roster, and the same device is refused when it opens the link again.
- **2000 segments** (400 five-segment strokes in one batch) render at **1.1 ms/frame** with the
  wall tool open and 102 tokens on the stage.
- Zero console errors; `pnpm typecheck`, `pnpm test` (116 tests) and `pnpm build` are green.

Not verified automatically: "a 200-segment dungeon in under 10 minutes" is a usability target
for a person with a real map, and the door swing animation is checked by eye (the screenshot
shows the open leaf), not asserted.

![GM drawing walls](assets/phase4-gm.png)

| Player view (doors only) |
|---|
| ![Player view](assets/phase4-player.png) |

### Phase 4 build notes

- **The editor has no Pixi in it.** `WallEditor` takes world points and the zoom, and emits
  batches. That kept it testable (14 tests run in Node against a fake server echo) and leaves the
  stage as a router: pointer → editor → batch → socket.
- **Optimistic, revision-counted walls.** The editor applies its own batches immediately and the
  server echo replaces them. It counts every mutation in `revision`, and the wall layer caches by
  `(revision, zoom bucket)`, so panning never rescans two thousand strokes.
- **Doors render separately.** Static walls are one cached `Graphics`. Doors and windows get
  their own, so a swing redraws a handful of lines. A door leaf rotates 80° about its first point
  over 220 ms; reduced motion skips the animation. While a swing runs, the render loop asks for
  frames, then goes idle again.
- **Players see doors, not walls.** Drawing every wall for players would reveal unexplored
  layout. Until Phase 5 lighting decides what is visible, players see doors and windows only;
  the GM sees everything plus a toggle handle on each door.
- **Movement blocking is a straight-line test.** A player's move from the committed position to
  the target is rejected if it crosses a wall that blocks movement (closed doors included). The
  start point is excluded, so a token on a wall line can step off it. Wall endpoints are
  included, so two strokes meeting at a vertex leave no gap. The GM is never blocked.
- **Group drags are one patch.** `token:moveMany` commits every valid move together and reports
  the first blocked token, so a party squeezing past a doorway moves everyone who fits.
- **Undo/redo is per GM tab, built on client ids.** Each edit records its redo and undo as wall
  batches. Deleting an id that is already gone is a no-op on the server, so an undo that races
  another edit cannot wedge the history. History resets when the scene changes.
- **Kick is a ban for that session.** `members.banned_at` is set, the socket gets `kicked`, and
  the handshake and the join route both refuse the seat. A different device with the invite can
  still join; revoking the invite is the stronger tool.
- **Two bugs found by the E2E run, both fixed:**
  - *Rejected-move toasts never showed.* This predates Phase 4: the resync after an error
    overwrote the message with "Resyncing…" and the snapshot then cleared it. Error resyncs are
    now quiet and keep the message.
  - *Nested React updates under a burst of patches.* Every patch copied every collection, so a
    token move handed the stage "new" walls. That made the editor notify React from inside an
    effect, and a 100-patch burst tripped React's update-depth limit. Patches now copy only the
    collections they touch, and the stage forwards editor state only when the panel would change.
- **Headless frame rate on battery.** On battery (18 %), headless Chromium on this Mac capped the
  page at 30 rAF/s even with the stage idle. The committed Phase 3 code measured the same. The
  renderer bench is unaffected. `E2E_MIN_FPS=25 pnpm e2e` lets the run pass unplugged; the
  default bar stays 40.

**Deferred from the Phase 4 plan:**
- Players opening doors near their token (planned as a flag, off by default). Not built; doors
  are GM-only.
- Merging two strokes into one. Split exists (context menu, "Split stroke here"). Merge is
  rarely needed because new strokes snap onto existing endpoints.
- Splitting `stage.ts` further. It dropped from 1,757 to about 1,400 lines; what remains is
  mostly the pointer state machine, which is one coherent unit.

## Phase 5 — Lighting & shadows (9 days) ✅ complete

**Goal:** the map starts dark; torches and fixed lights reveal it, walls and closed doors cast
shadows, players see black outside the light, and the GM sees a dimmed map.

Deliverables:

| Path | Purpose |
|---|---|
| `packages/shared/src/visibility.ts` | segment index, visibility polygon (angular sweep), one-way rule, `pointInPolygon`, light sizing (`feetToPixels`), `LIGHT_PRESETS`, `PLAYER_LIGHT_MAX_FEET` |
| `apps/web/src/table/layers/lighting.ts` | per-light fan meshes, additive lightmap at half resolution, blur, multiply composite; polygon cache with dirty tracking; `isLit` |
| `apps/web/src/table/stage.ts` | light collection (static, token, own-token glow), lightmap pass per frame, hidden tokens skipped for players, light tool, `L` preview |
| `apps/web/src/table/hud.ts` | light handles and radius ring (light tool) |
| `apps/web/src/table/LightPanel.tsx` | presets for new lights; radius, colour, brightness, on/off, delete for the selected one |
| `apps/web/src/table/Sidebar.tsx` | token light chips (Off + presets); GM lighting panel (ambient levels, player preview) |
| `apps/server/src/realtime/intents.ts` | player token lights capped at 60 ft |
| `packages/shared/src/visibility.test.ts` | 11 tests: golden empty-room and single-wall fixtures, doors/windows, one-way, index, 2000-segment timing |
| `apps/server/test/phase5.test.ts` | 3 tests: ambient, static light CRUD and permissions, the player light cap |
| `scripts/e2e.ts` | Phase 5 section judged on real screenshot pixels |

**Acceptance** — verified by `pnpm e2e` (Chromium, production build). Brightness is read from
real screenshots (decoded in the test), so it measures what a person would see:

- The player's map is black by default (luminance 0 on a 0–255 scale).
- The GM gives the player's token a torch from its panel. The floor around it reads ~42, a closed
  door 300 px away leaves the room behind it at **0.0**, and the map beyond the torch stays 0.0.
- Opening that door lights the room behind it on the next frame; closing it restores the shadow.
- The GM sees the same dark corner dimmed (~15, against 0 in player preview, `L`).
- GM and player compute an **identical** polygon for the torch, compared point by point.
- A monster moved into the dark is black on the player's screen, does not show a ring or name
  plate, and a tap on it selects nothing.
- The GM places a fixed light with the light tool and drags it to a new spot.
- After `WEBGL_lose_context` the player's lightmap is rebuilt and the torch is lit again.
- **12 lights + 2000 segments + 102 tokens: 2.6 ms/frame.** A door toggle recomputed 4 of the 13
  lights in **14.6 ms** (budget 16.7 ms).
- `pnpm typecheck`, `pnpm test` (130 tests) and `pnpm build` are green; zero console errors.

Not automated: the "3 devices" check is GM + player plus the GM's player preview, all in one
Chromium; ≥ 40 fps on an iPad needs the manual matrix in doc 06.

![GM view, dimmed](assets/phase5-gm.png)

| Player view (torch, door shadow) |
|---|
| ![Player view](assets/phase5-player.png) |

### Phase 5 build notes

- **Lightmap, not masks.** Each light is a fan `Mesh` built from its visibility polygon, with
  UVs into one shared radial-falloff texture. The meshes are drawn additively, tinted and faded
  by colour and intensity, into a screen-sized render texture cleared to the ambient grey. A
  4 px blur softens the shadow edges. The result is a sprite with `multiply` blending above the
  tokens and below the HUD, so black in the lightmap is black on screen: the map, the tokens and
  the doors all disappear in the dark with no per-object visibility code.
- **Half-resolution lightmap.** Light is smooth, so the lightmap renders at half the device
  resolution. That keeps the per-frame cost (one render-to-texture plus the blur) at about
  0.6–1 ms with a dozen lights.
- **Polygons are cached; frames are not.** A polygon is recomputed only when its light moves or
  resizes, or a wall touching its *lit region* changes. Checking the lit region, not the radius,
  is what keeps a door toggle cheap: in the 2000-segment test, lights already walled off from the
  door keep their polygon. Walls are diffed by object identity, since the store and the editor
  keep references for unchanged walls.
- **The sweep was made cheaper twice.** Shared vertices are deduplicated, rays use a flat
  `Float64Array` of segments, and each endpoint gets two rays (θ±ε) instead of three; the exact-θ
  hit is a fraction of a pixel from its neighbours. The first full run measured 68 ms for a door
  toggle; these changes and the lit-region check brought it to ~15 ms.
- **Players cannot interact with what they cannot see.** `isLit` (point in a light's polygon,
  inside 90 % of its radius) gates hover, hit testing, selection rings and name plates. A
  player's own tokens get a faint glow the size of the token, so they never lose themselves in
  the dark; it does not reveal anything beyond the token.
- **One-way walls:** light from the front (the side the debug normals point to, left of a→b) passes;
  light from behind is blocked. Windows let light through by default; closed doors do not.
- **Lights on a wall line shine both ways.** Ray hits at distance 0 are ignored. Otherwise a token
  standing exactly on a wall would go dark.
- **Light settings are chips, not sliders.** Every tap is one intent. A slider would stream
  updates into the room's 120-per-10 s budget and is fiddly on a tablet.
- **Player lights are capped at 60 ft** (Shadowdark's far band) on the server; the GM is not.
- **New light keys:** `I` toggles the light tool and `L` toggles "see what players see".
- **E2E flake fixed:** a player's rejected drag streams previews that keep the token drawn at the
  rejected spot on the GM's screen for up to 1.4 s. The Phase 4 door-handle tap could land on
  that ghost; the test now waits the previews out.

**Deferred:** explored-area memory (out of scope for v1). Per-token vision (darkvision, blinded) is
also deferred: everyone sees by light only, as in Shadowdark's darkness rules.

## Phase 6 — Dice (4 days) ✅ complete

**Goal:** anyone rolls from a tray; everyone sees 3D dice in the roller's colours tumble and land
on the same numbers, which the server decided.

Deliverables:

| Path | Purpose |
|---|---|
| `packages/shared/src/dice.ts` | formula parser (`NdM`, `kh`/`kl`, `d%`, modifiers), evaluator with dropped dice, `quickFormula` (Shadowdark advantage), limits |
| `packages/shared/src/{entities,events}.ts` | `RollDie.dropped`, `RollResult.label`, `Snapshot.recentRolls`, `roll:request.label`, `member:update` |
| `apps/server/drizzle/0006_*.sql` | unique `rolls(session_id, request_id)` |
| `apps/server/src/realtime/intents.ts` | idempotent `roll:request` (CSPRNG, own 20/10 s budget, secret routing), `member:update` (dice theme) |
| `apps/server/src/realtime/room.ts` | `recentRolls` per recipient in every snapshot |
| `apps/web/src/dice/geometry.ts` | d4–d20 polyhedra (d10 built by hand), per-face labels and UVs, `settleQuaternion` |
| `apps/web/src/dice/overlay.ts` | the lazy 3D tray: own canvas, cosmetic tumble that lands on the server's face, self-disposal |
| `apps/web/src/dice/{player,state}.ts` | lazy loading, reveal-after-landing, synthesized clatter behind the first gesture |
| `apps/web/src/table/{DiceTray,DiceCards}.tsx` | roll dialog (`R`), result cards, roll log |
| `apps/web/src/app/socket.ts` | `requestRoll` with resend-on-reconnect |
| `scripts/check-bundle.ts` | `pnpm build` fails if first paint passes 350 KB gzip or contains three.js |
| tests | `dice.test.ts` (8), `dice-geometry.test.ts` (14), `phase6.test.ts` (7), store (1) |

**Acceptance** — verified by `pnpm e2e` and the integration tests:

- **Five clients, 100 rolls, identical numbers.** The GM page, the player page and three bare
  socket clients each rolled 20 times. All five saw the same 100 rolls, compared by id, faces,
  total and theme.
- **The spectator sees the roller's theme.** The player picks emerald; the GM's copy of their
  roll carries `emerald`.
- **A roll during a reconnect resolves once.** A client sends a request and drops its socket;
  the new socket resends the same `requestId` and gets the same roll back. The GM sees exactly one
  roll with that id. (Integration test: the retry is answered to the requester only.)
- **Secret rolls never reach a player.** Checked live (E2E) and in snapshot history (integration).
- **Dice are lazy and tidy.** The dice chunk is not loaded until the first roll. The canvas
  appears for the roll, both result cards show the server's total, and the canvas and its WebGL
  context are gone a few seconds later.
- **Advantage** rolls `2d20kh1` and keeps the higher die.
- **Bundle:** first paint 310 KB gzip (entry 243 KB plus the Pixi chunks it preloads); the dice
  chunk with three.js is a separate 133 KB gzip. `pnpm build` enforces both.
- Every face of every die settles toward the camera with its number upright (unit-tested per
  face); opposite faces sum to n + 1.
- `pnpm typecheck`, `pnpm test` (160 tests) and `pnpm build` are green; zero console errors.

![Dice](assets/phase6-dice.png)

### Phase 6 build notes

- **three.js, not dice-box.** `@3d-dice/dice-box` decides results by physics and loads assets
  from a CDN by default; both fight "server decides, self-host everything". Plain three.js
  (one dependency) plus hand-built shapes gives a tumble that is constructed to end on the
  server's face: rotation = `settle · spin(axis, angle · (1 − ease(t)))`, so the spin decays to
  exactly the settle pose at t = 1. No physics engine, no assets; labels are canvas textures.
- **The d10 is built, not imported.** three.js has no pentagonal trapezohedron. Two apexes and
  two staggered rings of five vertices; the ring offset `a = h(1 − cos 36°)/(1 + cos 36°)` makes
  each kite planar (the face-grouping test proves it: exactly 10 faces). A d100 is shown as tens
  and units d10s; sizes with no physical die (d3, d7…) only appear on the card.
- **Rolls are events, not state.** `roll:result` is its own event, outside `rev`, so a burst of
  rolls never forces a resync. Snapshots carry the last 30 rolls the recipient may see.
- **Idempotency lives in the database.** The unique `(session_id, request_id)` index backs the
  check; a repeated id from the same member gets the stored roll, a repeated id from someone else
  is refused. The client keeps unanswered requests and resends them on reconnect (for up to
  60 s).
- **Cards wait for the dice.** A live roll is "rolling…" in the log until its dice land; then the
  card pops. History from a snapshot never animates or pops.
- **Separate canvas, separate lifetime.** The overlay has its own WebGL context, lives only while
  dice are on screen (1.6 s hold, 0.3 s fade), then disposes its renderer and forces context loss.
  The Pixi table keeps rendering on demand underneath; neither loop drives the other.
- **Formula typos are caught twice.** The tray parses locally for an instant message; the server
  parses again because the client is not trusted. Digits split by a space (`1d20 2`) are an
  error, not a d202.
- **Themes come from the system definition** (`shadowdark.diceThemes`), as decision D-3 intends;
  the server validates a theme against the campaign's system.
- **Sound** is a few bursts of filtered noise synthesized with WebAudio (no files). The audio
  context is only created on the first pointer gesture; a tray switch mutes it.
- **Reduced motion** skips the tumble; the card appears at once.

**Deferred:** rolling straight from a stat (no character sheet in v1); chat (`chat_messages` is
ready); dice that collide with each other (cosmetic only, not needed for FR-7).

## Phase 7 — Screen share (4 days) ✅ complete

**Goal:** the GM shares a screen, window or tab (a PDF handout, a map in another app) with every
player, peer to peer, at a frame rate tuned for detail rather than motion.

Deliverables:

| Path | Purpose |
|---|---|
| `packages/shared/src/events.ts` | `share:start/stop`, `rtc:signal` (offer/answer/ICE, size-capped), `share:state`, `share:viewer`, `share:viewer-left` |
| `apps/server/src/realtime/{intents,io,room}.ts` | sharer per room, sharer↔viewer-only relay with its own budget, viewers announced on join/rejoin, share ends when the sharer leaves |
| `apps/server/src/http/turn.ts` | TURN credentials refused to a kicked seat |
| `apps/web/src/share/session.ts` | host: one `RTCPeerConnection` per viewer socket, 1.1 Mbps / 10 fps caps, `contentHint: 'detail'`, pause by `replaceTrack(null)`; viewer: answer, ICE queueing, 15 s failure timeout |
| `apps/web/src/share/state.ts` | share UI store, `canShareScreen()` |
| `apps/web/src/table/ShareBar.tsx` | GM bar (watching count, pause, stop, failed viewers named) and the viewer panel (small/large/hidden, fallback message) |
| `apps/web/src/table/Toolbar.tsx` | GM share button, disabled without `getDisplayMedia` |
| `apps/server/test/phase7.test.ts` | 6 tests: GM-only start, viewer list, relay rules, reconnect, sharer leave/stop, TURN minting and the kicked-seat refusal |
| `scripts/e2e.ts` | five browser viewers, real WebRTC |

**Acceptance** — verified by `pnpm e2e` (Chromium, five viewer pages plus the GM):

- **720p at 8 fps to 5 players, GM upload 0.77–0.85 Mbps** across five runs (budget 6 Mbps).
  Each viewer decoded 1280×720 at 7.7–8.3 fps over a 4 s window.
- **Survives a player reconnect without restarting the share.** A viewer reloads and decodes the
  stream again; the other four keep receiving frames throughout and the GM's share never stops.
- **Pause** freezes every viewer on the last frame (no new frames for 1.5 s); **resume** brings
  frames back without renegotiating. **Stop** closes the panel for everyone.
- `pnpm typecheck`, `pnpm test` (166 tests) and `pnpm build` are green; first paint 313 KB gzip;
  zero console errors.

Not automated: the browser's screen picker (the run shares an animated 1280×720 canvas through
the same code path after the picker); TURN relaying across real NATs (loopback needs none). Both
are in the pre-session checklist (doc 05).

| Player watching (large) | GM sharing |
|---|---|
| ![Player view](assets/phase7-share.png) | ![GM view](assets/phase7-gm.png) |

### Phase 7 build notes

- **One peer connection per viewer socket.** Keyed by socket id, so a player with two tabs, or a
  GM watching from a second tab, simply counts as two viewers. The server only relays between
  the sharing socket and one viewer, and refuses viewer-to-viewer messages.
- **Viewers are announced, not polled.** `share:start` returns every seated socket to the GM as
  `share:viewer`; a socket that joins or rejoins during a share is announced the same way, and a
  leaving one as `share:viewer-left`. That is the whole reconnect story: the GM's client makes a
  fresh offer for the new socket id and nothing else changes.
- **Upload is capped per viewer.** `maxBitrate` 1.1 Mbps and `maxFramerate` 10 on each sender,
  `degradationPreference: 'maintain-resolution'`, so five players can never exceed ~5.5 Mbps.
  Static content encodes far below the cap (~0.8 Mbps total in the test).
- **Pause is `replaceTrack(null)`.** Connections stay up, viewers keep the last frame, and resume
  is instant. A viewer who joins during a pause gets the connection and waits for frames.
- **Failure is explicit.** If a viewer is not connected after 15 s (or ICE fails), they see why
  and what to do instead, and the GM's bar names who cannot connect. The game itself never
  depends on the share.
- **No public STUN** (superseded 2026-11, see "Hosting moved to a Cloudflare quick tunnel" below). ICE
  servers came only from `/api/turn` (the host's coturn). Without TURN configured, sharing
  worked on a LAN or loopback; across the internet it needed the runbook's coturn setup.
- **Chromium hides local IPs behind mDNS names** by default; two headless contexts cannot
  resolve them, so the E2E browser runs with `--disable-features=WebRtcHideLocalIpsWithMdns`.
  Real browsers on real networks are unaffected.
- **Stale sockets show as "connecting", not as missing viewers.** A page that navigates away can
  leave its socket on the server until the ping timeout (up to ~45 s), and `share:start` lists it
  as a viewer. The bar therefore says "5 watching · 1 connecting" rather than "5/6", and the E2E
  run counts connected peers from WebRTC stats. This was the cause of one intermittent E2E
  failure.
- **The large viewer letterboxes** to stay above the status bar on small screens (found in the
  E2E screenshot).
- **Tablets watch, they do not share.** The share button is disabled where `getDisplayMedia` is
  missing (iOS and Android browsers), with a tooltip explaining why.

**Deferred:** sharing audio (voice stays on Discord); a GM-side preview of what is being sent;
SFU relaying for larger tables (not needed at 1 + 8).

## Phase 8 — Hosting & hardening (3 days) ✅ complete

**Goal:** a laptop can host a public table safely, and the GM can prove it before every session.

Deliverables:

| Path | Purpose |
|---|---|
| `scripts/preflight.ts` | full pre-session check (config, secrets, disk, DB integrity, migrations, backups, local API, DNS, public URL identity, headers, TLS, port 80, STUN, TURN/TLS, TURN auth) |
| `scripts/lib/stun.ts` | minimal STUN/TURN client: Binding, authenticated Allocate with long-term credentials, MESSAGE-INTEGRITY, FINGERPRINT |
| `scripts/backup.ts` | kinds (nightly / pre-session / manual), integrity-checked copy, hard-linked assets, manifest, nightly retention |
| `scripts/restore.ts` | refuses while the app runs, verifies the backup, moves current data aside, migrates |
| `scripts/drill.ts` | automated restore drill against a real server |
| `scripts/setup-host.ts`, `deploy/templates/*` | `.env` with random secrets; Caddyfile, hardened `turnserver.conf`, launchd agents (app, nightly backup, DuckDNS) |
| `apps/server/src/env.ts`, `app.ts`, `auth/session.ts` | production secret checks, explicit CSP (no third parties, no eval), Secure cookies tied to HTTPS, no app-side HSTS |
| `apps/server/src/realtime/handshake-limit.ts` | socket handshakes limited per client IP (`X-Forwarded-For` trusted from loopback only) |
| `apps/server/src/db/maintenance.ts` | roll and chat retention at boot (`ROLL_RETENTION_DAYS`, default 90) |
| `apps/server/src/lib/turn-credentials.ts` | one TURN credential function for `/api/turn` and preflight |
| `apps/web/src/table/stage.ts` | `pixi.js/unsafe-eval`, so Pixi runs without `eval` under the CSP |
| `.github/workflows/{ci,nightly}.yml` | format, typecheck, tests, build budget, `pnpm audit`, restore drill, quick E2E; full E2E nightly |
| tests | `phase8.test.ts` (8), `scripts/lib/stun.test.ts` (8) |

**Acceptance** — verified here:

- **E2E in production mode.** The suite now runs the server with `NODE_ENV=production` and the
  real CSP. Full run green (all phases, perf benches, five-viewer share). The CI configuration
  (quick mode, SwiftShader WebGL as on hosted runners) is green locally too.
- **Restore drill:** `pnpm drill` passes in ~5 s: live backup, then more changes, stop, restore
  and start; the campaign, map file, GM login, token, `rev`, roll and player seat all come back.
- **STUN/TURN client** checked against the RFC 5769 test vectors (integrity and fingerprint, byte
  for byte) and a fake TURN server over real UDP (401 challenge, stale-nonce retry, wrong-secret
  detection).
- **Production refusals** tested by spawning the server: weak `SESSION_SECRET`, short
  `TURN_SECRET`.
- **Runbook dry run** on a fresh copy of the repository (no `node_modules`, data or `.env`):
  install, `setup-host --init`, build, start in production mode, pre-session backup,
  `preflight --local` all green, drill green. The steps that need sudo, a router or a public
  name (Caddy, coturn, port forwarding, DNS, certificates) were not executed here.
- `pnpm audit --prod`: no known vulnerabilities. `pnpm typecheck` (now including `scripts/`),
  `pnpm test` (182 tests) and `pnpm build` (316 KB first paint) are green.

Not verified here: a GitHub Actions run of the new workflows (YAML validated by Prettier;
the CI configuration was reproduced locally), and preflight's TURN checks against a real
coturn (coturn is not installed on this machine). `brew install coturn` and one
`pnpm preflight` would close that gap.

### Phase 8 build notes

- **The CSP had never run in a browser.** E2E used `NODE_ENV=test`, which disables it. Switching
  E2E to production mode found that Pixi refuses to start without `'unsafe-eval'`. The fix is
  Pixi's eval-free module, not a weaker CSP. A production deploy before this phase would have
  shown a blank table.
- **Helmet's defaults were wrong for this host.** `upgrade-insecure-requests` and HSTS broke any
  plain-HTTP run (a LAN table, the E2E suite), and `Secure` cookies keyed off
  `NODE_ENV=production` would have broken a production run over HTTP. Now: HSTS is Caddy's job,
  `upgrade-insecure-requests` and `Secure` cookies follow `APP_URL` being `https://`, and the
  directive list is explicit (`useDefaults: false`).
- **The test harness needed CSP-safe waits.** Playwright builds string predicates with `eval`
  when it has to poll, which the CSP blocks; `waitForState` now polls from Node with
  `page.evaluate`.
- **Preflight proves identity, not just reachability.** `/api/health` reports a random
  per-process id; preflight compares the id seen through the public URL with the local one, so
  "the internet reaches *this* laptop" is checked, not just "something answers on 443".
- **TURN is checked with the app's own credentials.** Preflight mints credentials with the same
  function as `/api/turn` and performs an authenticated Allocate (then frees it), so a pass means
  browsers will pass. The RFC test vector I first transcribed had wrong integrity bytes; the
  FINGERPRINT (a CRC over those bytes) proved the computed value right.
- **coturn must not relay into the LAN.** The generated config denies private, loopback,
  link-local, CGNAT and ULA peers except this laptop's own address. Stock configs allow them,
  which would let anyone with credentials reach devices on the home network.
- **Socket handshakes had no rate limit.** HTTP routes did; the WebSocket handshake (token
  verification plus DB lookups) did not. Now 30 per minute per client IP. Behind Caddy every
  connection comes from loopback, so the client IP is read from `X-Forwarded-For`, trusted only
  when the direct peer is loopback.
- **Backups hard-link assets.** Files are content-addressed and never rewritten, so links are
  safe and make a backup of a large map library nearly free. The DB copy is integrity-checked,
  and a failed check removes the partial backup.
- **`sqlite3 -readonly` cannot open a WAL database** whose `-shm` file does not exist yet (seen
  on the dev database); preflight opens it read-write for `quick_check`, which does not write.
- **E2E has three modes.** Full (~10 min), `E2E_SKIP_PERF=1` (CI nightly: no GPU), and
  `E2E_QUICK=1` (CI on every push). The server's stdout is not piped: production logs every
  request and an unread pipe would eventually block it.
- **The dry run's one long step was the laptop sleeping** (the system log shows 679 s of
  maintenance sleep on battery). That is exactly what `caffeinate` in `pnpm serve` is for.

## Phase 9 — Polish (first pass) ✅

This pass covered the four feature groups chosen for it plus a real-host verification. Pushing
to GitHub for a CI run was deferred at the owner's request.

### Real host tools (coturn 4.19, Caddy 2.11, installed with Homebrew on this Mac)

Run in the foreground only (no login services, no router changes), then stopped.

- `caddy validate` accepts the generated Caddyfile (including the new import-size route).
  Behind a local Caddy with `tls internal`, the app's CSP and Caddy's HSTS combine, WebSockets
  upgrade, and a spoofed `X-Forwarded-For` never reaches the app.
- **coturn found five real problems in the Phase 8 tooling, all fixed:**
  1. Under `brew services`, Caddy keeps certificates in `/opt/homebrew/var/lib/caddy`, not
     `~/Library/Application Support/Caddy`, so TURN over TLS would never have started.
  2. **No `external-ip`:** behind the home router, coturn advertised its LAN address as the relay,
     which remote players cannot reach, so TURN would silently not work across the internet.
     `setup-host` now renders `external-ip=<public>/<LAN>` and preflight fails when the relay
     address coturn hands out differs from the DNS address.
  3. `no-loopback-peers` is not a valid option in 4.19 (loopback is denied by default).
  4. `no-cli` is deprecated (the CLI is off by default).
  5. **The STUN/TURN client opened a new UDP socket per request.** Real coturn binds nonces to
     the client's address *and port*, so every authenticated Allocate got "438 Stale Nonce".
     The fake server in the unit tests did not model that; it does now, and the old code fails
     it.
- Preflight also crashed when `TURN_HOST` was an IP address (TLS SNI). Fixed.
- Verified end to end: preflight against real coturn (STUN ✓, TURN auth ✓, wrong secret
  reported as such), and **a real browser WebRTC data channel forced through coturn**
  (`iceTransportPolicy: 'relay'`, credentials from the app's own function): message delivered,
  selected candidate `relay`.

### Table play

| Path | Purpose |
|---|---|
| `packages/shared/src/entities.ts` | `SessionState` (combat, handout), `CombatEntry`, `orderCombat`, `ChatMessage`, `tokenRadius` |
| `apps/server/drizzle/0007_*.sql` | `sessions.state`, `chat_messages.whisper`, TOTP columns, `recovery_codes` |
| `apps/server/src/realtime/intents.ts` | `combat:*`, `chat:send`, `handout:show/hide`; owners may edit their token's stats |
| `apps/server/src/http/recap.ts` | `GET /api/sessions/:id/recap`: Markdown log of rolls and chat (GM) |
| `apps/web/src/table/InitiativePanel.tsx` | tracker: order, round, player rolls with DEX, foe side roll, turns |
| `apps/web/src/table/ChatPanel.tsx` | the session log (chat + rolls), whispers, recap download |
| `apps/web/src/table/Handouts.tsx` | GM upload/show/hide; player viewer with put-away and reopen |
| `apps/web/src/table/layers/tokens.ts` | HP bars (GM: all; players: party and their own) |

- **Initiative (Shadowdark):** the GM starts combat for the selected tokens; a player rolls d20 +
  DEX (−4..+4) for their own token, the GM rolls once for all foes; highest first, party wins
  ties; "End my turn" for the owner, Next/Prev/End for the GM; the current token gets a ring.
  Rolls are real server rolls, so the dice animate for everyone and land in the log.
- **HP bars** follow the no-hidden-information rule: players never see a monster's HP.
- **Chat** with whispers to the GM; the log interleaves chat and rolls.
- **Recap:** one click for the GM; whispers and secret rolls are marked.
- **Handouts:** images shown to everyone, persisted in session state so late joiners get them.

### Campaign export/import

`GET /api/campaigns/:id/export` → `.vtt.zip` (`campaign.json` plus every asset's original,
preview, thumbnail and tiles); `POST /api/campaigns/import` creates a new campaign with fresh
ids. A dependency-free ZIP module (`apps/server/src/lib/zip.ts`) with a strict reader: stored or
deflated only, CRC and size checked, inflation capped at the declared size (zip bombs), entry
names matched against exact patterns (no traversal), originals verified against their SHA-256
name. The Caddyfile allows 520 MB on the import route only.

### Security and bundle

- **Server-side fog:** players are no longer sent tokens they cannot see. Every patch is
  rewritten per player (puts and deletes as tokens enter and leave their light), snapshots and
  drag previews are filtered the same way, and unseen foes in the combat tracker are unnamed.
  Every client still advances `rev` in lockstep (a player's patch may be empty). The rules
  mirror the client's lighting with the same shared geometry. This closes the "read hidden
  monsters from devtools" risk accepted in Phase 5.
- **TOTP two-factor for the GM** (RFC 6238, verified against the RFC 4226/6238 vectors): opt-in
  enrolment confirmed by a first code, codes never accepted twice, ten single-use recovery
  codes (hashed), disable needs password and a code.
- **Code-splitting:** each page is its own chunk. First paint **321 → 83 KB gzip**; the table
  route (entry + Table chunk) is 254 KB. `pnpm build` now budgets both.

### Bugs found by this pass's tests (all fixed, with regression tests)

- A **damaged image** (valid header, corrupt pixel data) made uploads answer 500 instead of 415.
- A player-owned NPC token was put on the **foe side**, so the GM's foe roll overwrote the
  player's own initiative (found because two E2E runs produced equal initiatives).
- A shown handout **covered the GM's controls** (its backdrop sat over the sidebar); the GM now
  gets a compact "Showing players … View · Hide" bar.
- Phase 2 sync tests and the Phase 3–4 E2E checks silently relied on players receiving every
  token; they now run in daylight, and fog has its own tests.

**Acceptance:** `pnpm test` 218 tests (shared 50, web 61, server 99, scripts 8), `pnpm audit`
clean, and both the quick and the full E2E runs green in production mode. Measured in the full
run: 12 lights + 2000 segments + 102 tokens at 1.7 ms/frame; a door toggle recomputed 4 lights in
14.9–16.2 ms across two full runs (budget
16.7 ms: close, worth watching); 720p share to 5 viewers at 8 fps for 0.81 Mbps.

### Internationalisation (after the first pass)

Spanish is the default UI language, English the alternative, with an ES/EN switch in the lobby
header and the table bar (remembered per device). Built without a library (doc 02 §7b): one
typed catalog of ~560 messages, both languages side by side; server and parser messages are
translated on the client. Tests: catalog completeness, interpolation, server-message coverage
(fails when the server gains an untranslated error), formula errors; the E2E runs in English
(pinned per browser context) and adds a check that a fresh browser gets Spanish and the switch
works and persists. Cost: first paint 83 → 98 KB gzip (both languages ship in the entry chunk).

### Still open

- **A first green GitHub Actions run** (waiting for a push).
- A first real session over the Cloudflare quick tunnel (needs the owner's machine).
- Fog "explored" memory, players opening doors, door sounds, campaign templates.
- A QR code for TOTP enrolment (the key and an `otpauth://` link work today).
- Streaming export for very large campaigns (archives are built in memory; fine for hundreds of
  MB, not for many GB).

### Hosting moved to a Cloudflare quick tunnel (2026-11)

The Caddy + coturn + DuckDNS setup needed router port forwarding, a public IPv4 and a dynamic DNS
name, and its first real run stalled on the router. `pnpm public` now uses a Cloudflare quick
tunnel (Tailscale Funnel was tried first and dropped: it needs an account and console toggles):

- **Edge:** `cloudflared tunnel --url http://127.0.0.1:3000` gives a public
  `https://<words>.trycloudflare.com` address with Cloudflare's certificate. No account, domain
  or router setup; works behind CGNAT. Caddy, the Caddyfile, `turnserver.conf` and the DuckDNS
  agent are gone; `pnpm public` cleans up an old install and keeps its `.env` secrets.
- **The address changes on every tunnel start.** A launchd agent (`com.vtt.tunnel`) runs
  `scripts/tunnel.sh`, which reads the address from cloudflared's output, rewrites `APP_URL` in a
  production `.env` and restarts `com.vtt.app`. Invite links are built from `APP_URL` at display
  time, so the app always shows current links; links already sent break. Cloudflare's 100 MB
  request cap means large campaign imports are done locally.
- **Headers Caddy used to add** (HSTS, `Permissions-Policy`) are now sent by the app; HSTS only
  when `APP_URL` is https.
- **Screen share:** the tunnel carries no UDP, so coturn cannot sit behind it. `/api/turn` now always
  returns `STUN_URLS` (default `stun:stun.cloudflare.com:3478`) and adds TURN credentials only
  when `TURN_HOST`/`TURN_SECRET` point at an external TURN server. This relaxes the earlier "no
  public STUN" rule (NFR-6, D-1).
- **Preflight:** the router, port-80 and DNS checks are replaced by a tunnel check (cloudflared
  running, and the newest address in `logs/tunnel.log` equals `APP_URL`) and a STUN check; TURN
  checks run only when TURN is configured.
- **`pnpm public stop`** removes the agents (so they do not return at login), parks the
  production `.env` as `.env.public` and restores `.env.dev`; the next `pnpm public` swaps them
  back. Every `.env.*` is now gitignored.

### Map drawing (2026-12)

GMs can draw a map in the app instead of uploading one: plan, decisions and measurements are in
[doc 07](07-map-drawing-plan.md). Found and fixed on the way: deleting a wall did not refresh the
server's fog, so what it had hidden stayed hidden from players.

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
| Pure logic | Vitest | grid and segment geometry, wall editor, patch reducer, visibility polygon |
| API | Vitest + `app.inject()` | auth, authz, uploads, invite expiry |
| Realtime | Vitest (fake sockets) | permission matrix, rev gaps, idempotent rolls |
| End-to-end | Playwright | two browsers, reconnect, kill/restart, touch emulation |
| Manual matrix | — | Chrome, Safari, iPad Safari, one Android tablet |

Rules: geometry gets golden fixtures; every bug fixed gets a regression test; the two-browser
Playwright test runs in CI (quick mode on every push, the full run nightly) in production mode,
so the real CSP is always under test. `pnpm drill` proves backups restore.

## Risks

| Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|
| Lighting perf/complexity | Medium | High | Pure geometry core, dirty tracking, documented fallback |
| `table/stage.ts` grows past maintainable | High | Medium | Split into layer/input modules at the start of Phase 4 |
| Players read hidden state from devtools | Low | Low | Closed in Phase 9: tokens a player cannot see are never sent (walls still are) |
| Screen share across strict NATs | Medium | Medium | Public STUN, optional external TURN, preflight STUN check, fallback to image share |
| Laptop sleep mid-session | High | Low | Eager persistence, `caffeinate`, offline banner |
| Scope creep (sheets, rules) | High | Medium | Explicit out-of-scope list, Shadowdark module stays data-only |
| iOS texture limits | Medium | Medium | Tiles, DPR cap, texture budget guard, context-loss recovery |
| Public endpoint abuse | Low | High | Invite TTL/limits, rate limits, loopback binding, no player uploads |
| Dice visual mismatch complaints | Low | Low | Numbers are authoritative; theme + settle make it read correctly |

## Definition of done (v1)

A group of six can play a 3-hour Shadowdark session: GM uploads a map, draws walls, lights the
party's torches, runs monsters in the dark, everyone sees the same board and the same dice, and
nothing is lost when the laptop lid closes and reopens.
