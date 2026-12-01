# 07 · Map drawing: execution plan

Status: implemented (Phases 0–6). Decisions marked **D-n** are listed in §9.

## 1. What we are building

A GM can create a scene without an image: a black ("solid rock") canvas with a grid, on which
rooms are carved and filled.

| Requirement | How it is met |
|---|---|
| Black empty canvas | New scene kind `drawn`, sized in cells |
| GM sets the grid | Cell size, columns × rows at creation; always a square grid (D-3) |
| Square tool, snaps to grid | Drag covers whole cells; a click carves one cell |
| Circle tool, no snap, radius slider | A round brush: click stamps a circle, drag sweeps it (D-1) |
| Overlapping shapes merge | Boolean union on one stored floor geometry |
| Walls on the contour as you draw | Walls derived from that geometry in the same patch |
| Circles approximated by nodes | Vertex count from an error tolerance (§4.2) |
| Subtract by default, "add" option | Modes **Carve** (default) and **Fill** |
| Columns | Filling inside a room makes a hole ring, which gets its own closed wall |

Out of scope: hex and gridless maps (hex is for overland travel maps), textures, furniture/stamps, polygon or curved-corridor tools, importing an image
into a drawn scene, several GMs drawing at once, moving a room after it is drawn.

## 2. Core idea

The **floor** (what has been carved) is the only stored truth. Rock is everything else.

```
floor' = carve ? floor ∪ shape : floor − shape      then ∩ canvas, cleaned
walls' = contour(floor') − openings(doors, windows)
```

Overlap handling, columns, refilling and wall placement all fall out of these two lines. We never
edit walls per stroke, so walls and picture cannot drift apart.

**The server does the geometry.** The client sends the stroke, not the result, consistent with
"intents are requests, never state replacements" (`events.ts`). The preview is only a shape drawn
by Pixi, so the browser needs no boolean library and the bundle budget is untouched. The preview
stays on screen until the patch (or an error) arrives.

### What happens on one stroke

1. Pointer down/move: the `DrawEditor` updates a ghost (rectangle, or a round-capped line of
   width 2r). Nothing is sent.
2. Pointer up: `map:draw { mode, shape }`.
3. Server: validate → shape polygon → boolean → clean → derive walls → diff against the current
   derived walls.
4. One `publish()`: `put drawing` + wall puts/deletes, **one revision**, one SQLite transaction.
5. Clients redraw the floor; `LightingLayer` and server fog pick the walls up as they do today.

## 3. Data model

**`scenes.map_kind`**: `'image' | 'drawn'`, default `'image'`.

**`drawings` table** (`scene_id` PK, cascade; `rings` JSON; `updated_at`). Not a column on
`scenes`: the whole scene is re-sent on every ambient-light or hex-reveal change, and it is listed
on the campaign page.

```ts
Drawing = { sceneId, rings: [number, number][][], canUndo, canRedo, updatedAt }
```

Rings are closed implicitly. Outer rings and holes have opposite winding. Coordinates are world
pixels rounded to 0.01 (as `walls/editor.ts` already does); booleans run on integers (×100).
Limits: 2 000 rings, 20 000 points, enforced before committing.

**`walls.source`**: `'manual' | 'drawing'`, default `'manual'`. Clients cannot set it, and the
server refuses client puts/deletes on `drawing` walls.

**Protocol**

| Change | Detail |
|---|---|
| `map:draw` | `mode: 'carve' \| 'fill'`; `shape`: `rect {x,y,w,h}` or `brush {points ≤ 500, radius}` |
| `map:undo`, `map:redo`, `map:clear` | GM only; clear is undoable |
| `map:done` (server → GM) | `requestId`, `changed`: answers every handled stroke, so the preview also clears when a stroke changes nothing |
| `PatchCollection` | + `drawing` (put only) |
| `Snapshot` | + `drawing: Drawing \| null` |
| `SceneInput` | + optional `mapKind`, `gridSize`, `cols`, `rows`; `drawn` forces `gridType: 'square'` |
| `ScenePatch` | omits `mapKind` |

History is a server-side stack of floors per room (50 entries, in memory, lost on restart). It
holds floors only; walls are re-derived with the doors that exist at undo time.

## 4. Geometry (`apps/server/src/mapping/`)

Pure functions, no DB or sockets: `shapes.ts`, `boolean.ts`, `floor.ts`, `contour.ts`,
`openings.ts`, `diff.ts`. Pointer-side helpers (`cellRect`, brush simplification) go in `packages/shared/src/draw.ts`.

### 4.1 Boolean library

Requirement: integer robustness. Our input is the worst case for float clippers, because
grid-snapped rectangles constantly produce collinear, coincident edges.

| Candidate | Notes |
|---|---|
| **`clipper2-ts`** (preferred) | Pure TS port of Clipper2, booleans + offsetting, no deps; version is `2.0.1-20` (prerelease-style) |
| `clipper-lib` 6.4.2 (fallback) | Clipper 1; same model, not updated since 2022 |
| `polygon-clipping`, `polyclip-ts` | Float-coordinate input, no offsetting; not preferred |
| wasm builds | Avoided: no need for a wasm toolchain on either side |

Wrapped in `boolean.ts` so it can be swapped.

**Phase 0 result: `clipper2-ts` chosen.** Five seeds × 600 mixed carve/fill strokes on 80 × 80
cells, checked against a point-by-point replay of the strokes:

| | p50 | p95 | max | Wrong samples | Bad rings |
|---|---|---|---|---|---|
| `clipper2-ts` | 0.73 ms | 1.24 ms | 13.2 ms | 0 / 19 953 | 0 |
| `clipper-lib` | 1.82 ms | 9.48 ms | 24.9 ms | 0 / 19 953 | 0 |

Edge-touch merges, corner-touch stays two rings, nested rings keep their winding, fill-all gives
an empty floor. Two findings for Phase 1: unions leave collinear vertices at joins (§4.3 step 2 is
needed), and these dense maps reach **4 100–4 450 contour vertices**, about twice the 2 000
segments the lighting budget was measured at.

### 4.2 Shapes

- **Rect:** exact four corners.
- **Circle:** error tolerance `e = clamp(r × 0.005, 0.5, 2)` px;
  `N = ceil(π / acos(1 − e/r))`, rounded up to a multiple of 4, clamped to 16–64. At 100 px/cell:
  r = 1 cell → 32 nodes, r = 5 cells → 52.
- **Swept brush:** simplify the pointer path (Douglas–Peucker, `r/20`), then offset by `r` with
  round joins and caps at the same tolerance.

### 4.3 Cleaning, after every operation

1. Intersect with the canvas rectangle; rooms at the edge still get walls.
2. Remove vertices within 0.01 px of the line of their neighbours (collinear, or rounding left by a
   cut that was later undone). Store rings in canonical order, so equal floors are deeply equal.
3. Drop floor islands and rock specks below 1 % of a cell. **Never** simplify axis-aligned
   corners: snapped geometry must survive bit-exact.

Edge cases, each with a golden test:

| Case | Behaviour |
|---|---|
| Rooms share a full or partial edge | They merge, so a corridor drawn up to a room connects (D-2) |
| Rooms touch at one corner only | Stay separate: no light or movement through the pinch |
| Room fully inside another | No change, no patch, no history entry |
| Fill across a room | Splits it in two, walls on both sides |
| Fill over everything | Floor empty, all derived walls deleted |
| Floor island inside a filled hole | Nested rings keep their winding |
| Circle tangent to a rectangle | No sliver, no self-touching ring |

### 4.4 Walls from contours

Each ring becomes closed polylines with `WALL_DEFAULTS.wall` and `source: 'drawing'`, **chunked to
at most 32 segments**. A connected dungeon can be one enormous ring, and lights are invalidated by
the bounds of changed walls; chunks keep that local and stay far below the 2 000-point limit.

`diff.ts` keeps every existing derived wall whose segments all still exist in the new contour, and
chains only the uncovered segments into new walls. Result: small patches and stable ids, and
lights elsewhere are not recomputed. When fragmentation exceeds 2× the ideal chunk count, rebuild
all chunks. `Patch` carries at most 10 000 ops, enough to clear or rebuild any floor the limits allow
as one revision. (It was 1 000 until the Phase 6 performance test showed that a map of more than 1 000
walls could be drawn but not cleared.)

### 4.5 Doors (the hidden problem)

A door drawn on top of a contour wall would never work: opening it leaves the wall behind it
blocking light and movement. So doors, windows and one-way walls **cut** the contour:

- If both ends of a manual door/window/one-way stroke lie on the same ring (tolerance 5 % of a
  cell) and the shorter arc between them is ≤ 1.5 × the chord, that arc is left out of the walls.
  The arc rule makes doors work on curved walls too, and stops a door across a corridor mouth from
  deleting the room behind it.
- Adding, moving, restyling or deleting such a stroke re-derives in the **same patch**. Deleting a
  door closes the wall again.
- `WallEditor.snap` also snaps to the floor outline (not the derived walls, which have gaps where
  doors are), preferring an outline point that is on the grid. For every kind of stroke, so a manual
  divider wall meets a curved wall exactly too.
- A door whose wall has been carved or filled away is kept, not deleted; the GM sees it and decides.

Derived walls are read-only in the Walls tool (not selectable). Manual walls are never touched by
the drawing, so a thin divider inside a room is drawn with the Walls tool as today.

## 5. Client

| Piece | Change |
|---|---|
| `table/draw/editor.ts` (new) | Tool state (shape, mode, radius), ghost, no Pixi; unit-tested like `WallEditor` |
| `table/layers/drawing.ts` (new) | Black canvas, floor rings painted outer → hole → island by nesting depth (opaque, so no cut-outs needed), thin contour line for all roles |
| `layers/map.ts` | Placeholder off for drawn scenes |
| `layers/grid.ts` | Dark grid on floor needs contrast; light lines on rock for the GM only |
| `table/stage.ts` | `Tool` + `'draw'`, press mode `draw`; keep logic in the editor: this file is already 1 720 lines |
| `table/DrawPanel.tsx` (new) | Square/Circle, Carve/Fill, radius slider (0.25–10 cells, shown in cells and feet), undo/redo, clear (confirm) |
| `Toolbar`, `Table`, `TableStage`, `store/table.ts`, `debug.ts` | Wiring |
| `pages/Campaign.tsx` | "Draw a map" scene creation: columns × rows, cell size |
| `i18n/*` | Spanish and English, including new server errors |

Interaction:

- Left-drag draws. Pan with Space+drag or two fingers; a second finger cancels the stroke.
- **Shift** inverts Carve/Fill for one stroke; **Alt** frees the square from the grid; `[` `]`
  change the radius; `D` selects the tool; Esc cancels the ghost; Ctrl/Cmd+Z goes to the drawing
  history while the Draw tool is active, the wall history in the Walls tool.
- The ghost is tinted by mode and the circle outline follows the cursor (hover).
- While the Draw tool is active the GM sees the map fully lit; players are unaffected.
- The Draw tool exists only on drawn scenes, which are always square (D-3).

## 6. Interactions with existing features

| Area | Work |
|---|---|
| **Server fog bug** | `SessionRoom.commit` bumps `wallsVersion` on wall *puts* only (`room.ts:288`). A delete-only patch leaves the visibility index stale, so players' fog ignores the removed wall. Pre-existing; "fill everything" and undo would hit it constantly. Fix first, with a regression test |
| Recalibration | On a drawn scene the grid type is always `square`, from creation; cell size and offset lock once anything is carved (both server-enforced on both HTTP and `scene:update`). The calibration panel hides the grid-type choice. Canvas size may change but **crops/extends instead of stretching** (`gridScale` x = y = 1), then re-derives walls |
| Rescale | `rescaleOps` must not scale derived walls independently of the floor |
| Join token | `freeSpot` can place a new player in rock; prefer cells whose centre is on floor |
| Export/import | `drawings` array (default `[]`), `map_kind`, `walls.source` (default `manual`); old archives keep importing |
| Map upload | Hidden/refused for drawn scenes; an image scene cannot become drawn in v1, except an empty square-grid one |
| Secrecy | Players receive the floor, as they receive the map image and walls today; darkness hides it. Unchanged risk level |
| Backups | Same SQLite file; nothing to do |

## 7. Phases

Each phase ends green on `pnpm typecheck`, `pnpm test`, `pnpm format:check`.

**Phase 0 · Gate and bug fix (done).** Spike `clipper2-ts` against `clipper-lib`: 600 random mixed strokes
on an 80 × 80 canvas. Pass: no invalid rings; sampled points match a replay of the strokes; p95 ≤ 15 ms per
stroke; edge- and corner-touch behave as in §4.3. Fix `wallsVersion`.

**Phase 1 · Geometry core (done).** `mapping/*` and `shared/draw.ts` with golden tests, plus a seeded fuzz
test: after N random strokes, sampled points must agree with a reference replay of the strokes
(outside the circle tolerance), every contour must close, and walls must equal contour segments.

**Phase 2 · Data and protocol (done).** Migration 0011, schemas, mappers, snapshot, `map:*` intents,
history (dropped when the last person leaves the table), `source` protection, recalibration rules, scene creation, export/import. Tests: permission
matrix, non-square grids refused, one revision per stroke, undo/redo, limits, restart persistence.

**Phase 3 · Render and draw squares (done).** Layer, editor, panel, scene creation UI, square tool with
Carve/Fill and undo. *First usable milestone: requirements 1–3 for rectangles.*

**Phase 4 · Circle brush (done).** Slider, hover outline, stamp and sweep, touch behaviour.

**Phase 5 · Doors (done).** Snapping to the contour and read-only derived walls in the Walls tool. (Contour
cutting, re-derivation and the server's refusal to edit derived walls came with Phases 1–2.)

**Phase 6 · Finish (done).** Join token on floor, scene-card thumbnail (SVG from the rings), E2E, docs
01–04 and README, sector index for `computeVisibility` (§8).

Dependencies: 0 → 1 → 2 → 3, then 4 and 5 in either order, then 6.

## 8. Acceptance

E2E (two browsers, quick mode):

1. GM creates a drawn scene: canvas is black, no walls.
2. Two overlapping rectangles: one ring, and no wall segment inside the union.
3. A circle over a room's edge: one ring, curved part within tolerance, walls match.
4. Fill inside the room: a closed column casts a shadow on the player's screen.
5. Fill across a corridor: the player's token is refused passage; undo restores it.
6. A door on a contour wall: closed blocks light and movement, open lets both through.
7. Reload and server restart: identical floor and walls.

Performance: a 600-stroke map stays under the existing frame budget, and a stroke appears on other
screens within 150 ms on a LAN. The existing lighting budget is the real ceiling: a door toggle in
a 2 000-segment scene measured 14.9–16.2 ms against 16.7 ms, so Phase 1
benchmarked lighting on dense drawn maps (Node, 200 lights standing on floor, 600 strokes on
80 × 80 cells):

| Map | Segments | 600 px light p50 / p95 | 1 200 px light p50 / p95 | Index rebuild p50 | Stroke p50 / p95 / max |
|---|---|---|---|---|---|
| Existing 2 000-segment test | 2 000 | 0.96 / 1.46 ms | 6.34 / 15.22 ms | 0.27 ms | — |
| Rooms | 1 106 | 0.05 / 0.06 ms | 0.19 / 0.30 ms | 0.20 ms | 0.6 / 1.0 / 2.3 ms |
| Mixed | 4 620 | 0.21 / 0.49 ms | 1.31 / 2.98 ms | 0.59 ms | 4.3 / 6.4 / 10.0 ms |
| Caves only | 7 540 | 0.47 / 1.06 ms | 3.85 / 8.29 ms | 0.94 ms | 7.0 / 14.9 / 72.8 ms |

Cost follows the density around a light, not the total, so the §4.2 tolerance stays as it is. A
stroke changed at most 13 walls. Phase 6 checks the browser in the full
E2E run. It first failed: on a deliberately extreme map (4 152 points in 20 × 12 cells) one door cost
180 ms of shadow geometry, and the server's fog delayed strokes to 302 ms. `computeVisibility` now
sorts segments into directions before casting rays. The result is identical (compared bit for bit on
4 600 cases) and 5–12× faster: 180 → 20 ms there, and 14.5 → 4.4 ms for the door toggle in the
existing 2 000-segment scene. On battery, run E2E with `E2E_MIN_FPS=25`.

| Risk | Mitigation |
|---|---|
| Library defect | Wrapper, fuzz test, named fallback |
| Too many segments in caves | Tolerance, path simplification, segment count in the panel, hard limits |
| Wall diff bugs | Property test: diff applied to old walls equals a fresh derivation |
| `stage.ts` growth | All draw logic in `draw/editor.ts` |

## 9. Decisions (confirmed)

| # | Question | Decision |
|---|---|---|
| D-1 | Circle: stamp only, or also drag as a brush? | Both |
| D-2 | Rooms that share an edge but do not overlap | Merge. To keep them apart leave a cell of rock, or add a thin wall with the Walls tool |
| D-3 | Grid types | Square only. Hex grids are for overland travel maps, out of scope |
| D-4 | Derived walls | Read-only; change them by drawing, or cut them with doors |
| D-5 | Where drawing happens | At the table, in a live session, like walls and lights today. Players already seated see it live |
