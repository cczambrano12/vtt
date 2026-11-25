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
Phase 6  Dice ....................... 4 d   ← next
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
| GM cannot kick or ban a single member (only end the session or revoke invites) | FR-3 acceptance | ✅ Phase 4 |
| Double-tap to fit and two-finger tap for the menu are not implemented | doc 06 §2 | ✅ Phase 4 |
| `W`, `T`, `L`, `R` shortcuts not implemented (`M`, `G`, `0`/`F`, `+`/`-`, `Esc`, `Del` are) | doc 06 §7 | `W`/`T` ✅ Phase 4; `L` ✅ Phase 5; `R` Phase 6 |
| Players can patch `tokens.light` with no radius or intensity cap | doc 03 tokens | ✅ Phase 5 (60 ft cap) |
| `rolls` has no unique `(session_id, request_id)` index, so idempotency is not enforced yet | FR-7 | Phase 6 |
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

Notes carried in from Phases 4–5:

- **Rolls are an event stream, not state.** `roll:result` is its own event, not a `rev` patch,
  so a burst of rolls never forces a resync. The snapshot carries `recentRolls` for late joiners.
  Give `roll:request` its own rate budget (e.g. 20 per 10 s) so rolling never eats the mutation
  budget that wall and token edits share.
- **Dice draw on their own canvas.** A DOM canvas above the Pixi stage (`pointer-events: none`),
  mounted only while dice are on screen and disposed after they settle. It must not join the
  Pixi render loop: the table renders on demand, and a second WebGL context on an iPad is only
  affordable for the few seconds of a roll.
- **Bundle headroom.** The initial bundle is ~248 KB gzip after lighting. The dice module must be
  a dynamic `import()` (its own chunk), and the build should fail if the entry chunk passes
  350 KB gzip, so the budget is checked by the build rather than by eye.
- **Reduced motion** shows the result card without a tumble, like the door swing.
- **E2E:** two browsers already run; add three socket-only clients (no extra pages, which slow
  headless rAF) that record `roll:result` payloads, and compare all five for 100 rolls.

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
| Pure logic | Vitest | grid and segment geometry, wall editor, patch reducer, visibility polygon |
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
