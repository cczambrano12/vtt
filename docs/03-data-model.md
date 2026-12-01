# 03 — Data Model and Contracts

## 1. Relationship overview

```
campaigns ──< scenes ──< tokens
    │            ├──< walls
    │            ├──< lights
    │            ├──── drawing (0..1)
    │            └──> assets (map)
    ├──< assets
    └──< sessions
           ├──< members ──< rolls
           │        └──< chat_messages
           └──< invites

users ──< auth_sessions   (GM accounts and their login sessions)
```

All ids are opaque prefixed hex strings (`cmp_…`, `scn_…`, `ses_…`, `mem_…`, `ast_…`), so a
log line or URL tells you the entity type at a glance. All timestamps are **epoch milliseconds**
(`INTEGER`), not text — ordering and comparisons stay trivial.

## 2. Tables

### campaigns
| Column | Type | Notes |
|---|---|---|
| id | text PK | |
| name | text | 1–120 chars |
| description | text | default `''` |
| system_id | text | default `shadowdark` |
| created_at | integer | |

### scenes
| Column | Type | Notes |
|---|---|---|
| id | text PK | |
| campaign_id | text FK → campaigns | cascade delete |
| name | text | |
| sort | integer | display order |
| map_kind | text | `image` \| `drawn`; chosen once (an empty square image scene may become drawn) |
| map_asset_id | text FK → assets, nullable | always null on drawn scenes |
| grid_type | text | `square` \| `hex` \| `none` |
| grid_size | real | px per cell |
| offset_x / offset_y | real | calibration offset in px |
| width / height | real | world size in px |
| ambient_light | real | 0..1, default 0 (dark) |
| created_at / updated_at | integer | |

`grid_size` is the square edge for `square` grids and the hex circumradius for `hex`; offsets are
the world-pixel origin shift of the first cell. Hexes are pointy-top with a half-cell offset on
odd rows, and the same `@vtt/shared` maths drives rendering, snapping and range measurement.

### assets
| Column | Type | Notes |
|---|---|---|
| id | text PK | |
| campaign_id | text FK | |
| kind | text | `map` \| `token` \| `handout` |
| original_name | text | display only |
| mime | text | after re-encode (always `image/webp`) |
| bytes | integer | |
| sha256 | text, **not unique** | content address; two rows may share a file |
| width / height | integer | |
| thumb_path | text, nullable | 256 px long edge |
| preview_path | text, nullable | 2048 px long edge |
| tile_manifest | text JSON, nullable | for maps > 4096 px |
| created_at | integer | |

`assets_campaign_idx` speeds up listing a campaign's assets. Files on disk are shared by
content address, so deleting one asset row must check whether another row still references the
same `sha256` before unlinking the file.

### tokens
| Column | Type | Notes |
|---|---|---|
| id | text PK | |
| scene_id | text FK | cascade |
| name | text | |
| kind | text | `pc` \| `npc` \| `monster` \| `object` |
| asset_id | text FK → assets, nullable | falls back to initials disc |
| x / y | real | centre, world px |
| w / h | real | world px |
| rotation | real | degrees |
| z | integer | stacking |
| locked | integer bool | GM only may move when set |
| owner_member_id | text FK → members, nullable | players move only their own |
| stats | text JSON | `Record<string, number \| string>` |
| conditions | text JSON | `string[]` |
| light | text JSON, nullable | `{ enabled, radius, color, intensity }` |
| created_at / updated_at | integer | |

A player's patch is limited to `name`, `rotation`, `conditions` and `light`, and only on a token
they own; a locked token accepts no move from a player at all. The GM may patch every field and
drag any token. `z` must be an integer because it is used directly as the render sort key.

### walls
| Column | Type | Notes |
|---|---|---|
| id | text PK | |
| scene_id | text FK | cascade |
| points | text JSON | `[[x,y], …]` polyline, ≥ 2 |
| kind | text | `wall` \| `door` \| `window` \| `oneWay` |
| open | integer bool | doors only |
| blocks_light | integer bool | default true |
| blocks_move | integer bool | default true |
| secret | integer bool | doors only; redacted for players |
| source | text | `manual` \| `drawing` |
| created_at | integer | |

One polyline row per drawn stroke; `wallSegments()` in `@vtt/shared` expands it into segments.
Defaults per kind (`WALL_DEFAULTS`): walls and doors block light and movement, windows block
movement only, one-way walls block light only. An open door or window blocks neither.
The GM client may pre-assign the id (for undo/redo); it must match the server format
(`wal_` + 20 hex) and be either new or already in this scene. The same rule applies to lights
(`lit_…`).

`source` is set by the server. `drawing` walls are derived from the scene's floor: clients cannot
create, change or delete them, and they change only when the drawing (or a door in it) does.

### drawings
| Column | Type | Notes |
|---|---|---|
| scene_id | text PK, FK | cascade; no row means nothing is carved yet |
| rings | text JSON | `[[[x,y], …], …]`: closed rings, outlines with positive area, holes negative |
| updated_at | integer | |

The floor of a drawn scene; everything else is rock. Rings are stored in canonical order, rounded to
0.01 px, at most 2000 rings and 20 000 points. It is its own table because scenes are re-sent on
every ambient-light change. Undo history is kept in the room's memory and is not persisted.

### fogs
| Column | Type | Notes |
|---|---|---|
| scene_id | text PK, FK | cascade; no row means nothing is erased |
| rings | text JSON | like `drawings.rings` |
| updated_at | integer | |

Where the GM erased the darkness, in world pixels, on any kind of scene and grid. It stretches with a
map image and is cropped with a drawn canvas. Single hexes revealed from the context menu stay in
`scenes.revealed_hexes`; a hex the GM paints darkness over moves into `rings` first, so it can be
half dark. Undo history covers both, lives in the room's memory and is not persisted.

### lights
| Column | Type | Notes |
|---|---|---|
| id | text PK | |
| scene_id | text FK | cascade |
| x / y | real | static lights only |
| radius | real | world px |
| color | text | `#rrggbb` |
| intensity | real | 0..1 |
| enabled | integer bool | |
| created_at | integer | |

Token-attached lights live in `tokens.light` (no extra rows, no join on hot path). Radii are
world pixels; the UI works in feet (`feetToPixels`: 5 ft per cell, measured by the square edge or
the hex width). A player's patch to their own token's light is clamped to 60 ft on the server;
the GM is not capped.

### sessions
| Column | Type | Notes |
|---|---|---|
| id | text PK | |
| campaign_id | text FK | |
| scene_id | text FK | |
| status | text | `live` \| `ended` |
| rev | integer | last broadcast revision, persisted |
| state | text JSON | `SessionState`: `{ combat, handout }` (Phase 9), written in the same transaction as the revision |
| scene_states | text JSON | what the table left in other scenes: `{ [sceneId]: { combat, seated[] } }`; never sent to clients |
| created_at / ended_at | integer | |

`scene_id` changes when the GM switches scene (`POST /api/sessions/:id/scene`): everyone gets a new
snapshot at the next revision. Tokens belong to their scene, so each player gets a fresh token on
their first visit and finds it as they left it later; combat waits with its scene. `seated` lists
the players who already had their token there, so one the GM deleted is not made again.

`rev` lives on the row rather than in memory so a server restart resumes at the same revision
instead of rewinding clients that already applied later patches.

### members
| Column | Type | Notes |
|---|---|---|
| id | text PK | |
| session_id | text FK | cascade |
| role | text | `gm` \| `player` \| `spectator` |
| display_name | text | |
| color | text | assigned per seat |
| dice_theme | text | e.g. `ruby`, `obsidian` |
| guest_key | text | random, stored in localStorage |
| user_id | text FK → users, nullable | GM only |
| last_seen | integer | |
| banned_at | integer, nullable | set by a GM kick; the seat is refused afterwards |

Unique on `(session_id, guest_key)`, which is what makes a refresh reuse the same seat instead
of creating a duplicate member. A kicked member has `banned_at` set: their member token is refused
at the socket handshake (`banned`) and their `guestKey` is refused by the join route (`403
banned`). Banned members are left out of room snapshots. The member token handed to the browser is a signed
`memberId.guestKey` pair, not a DB column.

The GM also gets a member row, created on socket connect with `role = 'gm'`, `user_id` set and
`guest_key = gm_<userId>`. One member shape then covers presence, rolls, chat and token
ownership without special-casing the host.

### invites
| Column | Type | Notes |
|---|---|---|
| id | text PK | |
| session_id | text FK | cascade |
| token_hash | text | SHA-256 of the code, used for lookup |
| code_cipher | text, nullable | AES-256-GCM sealed code, for redisplay to the GM |
| expires_at | integer | |
| uses / max_uses | integer | `uses` increments only for a new member |
| revoked_at | integer, nullable | |
| created_at | integer | |

The raw code is 128 random bits, base64url-encoded (22 chars). Only the hash is stored for
lookup; `code_cipher` exists so the GM can see and re-copy links later. Deleting the sealed copy
disables redisplay without breaking joins.

### rolls / chat_messages
`rolls(id, session_id, member_id, request_id, formula, results_json, total, secret, created_at)`
`chat_messages(id, session_id, member_id, body, roll_id, whisper, created_at)`

`results_json` holds `{ dice: { sides, face, dropped }[], modifier, label, theme }`; the theme is
captured at roll time so history keeps the colours it was rolled in. `formula` is normalised
(`2d20kh1+3`). `secret` rolls are delivered to the GM and the roller only, live and in snapshot
history. A unique index on `(session_id, request_id)` makes `roll:request` idempotent: a retried
id from the same member returns the stored roll; from another member it is refused.

### users
| Column | Type | Notes |
|---|---|---|
| id | text PK | |
| name | text, unique | GM display name |
| password_hash | text | `scrypt` with `N=32768, r=8, p=1` |
| totp_secret | text, nullable | TOTP secret sealed with AES-GCM; null = two-factor off |
| totp_pending | text, nullable | secret being enrolled, until a first code confirms it |
| totp_last_step | integer, nullable | last accepted 30 s step: a code is never accepted twice |

`recovery_codes(id, user_id, code_hash, used_at, created_at)`: ten single-use codes per
enrolment, stored as SHA-256 hashes.
| created_at | integer | |

Only the GM needs an account; players are session-scoped `members`. The first-run setup route
creates the single row and refuses further setup attempts.

### auth_sessions
| Column | Type | Notes |
|---|---|---|
| id | text PK | SHA-256 of the httpOnly cookie token |
| user_id | text FK → users | cascade |
| created_at / last_seen | integer | |
| expires_at | integer | 30 days after login |

Storing only the hash means a database leak cannot be replayed as a login. Sessions live on the
server so logout, expiry, and "sign out everywhere" are real deletions rather than client-side
forgetfulness. Expired rows are pruned opportunistically on login.

## 3. Invariants

Enforced server-side, in one place (`realtime/intents.ts`):

1. A player may only `token:move` a token where `owner_member_id === self.id` and
   `locked === false`, and only along a straight line that crosses no wall blocking movement
   (an open door does not block). The GM is never blocked.
2. Only `role === 'gm'` may add/remove tokens, draw walls, create lights, or change scenes.
3. Token position is clamped to `[0, scene.width] × [0, scene.height]`; `w/h` are clamped to
   sane ranges; `z` is an integer.
4. `door:toggle` only changes `open`. Geometry changes go through `wall:save` / `walls:batch`
   (GM editing). In a batch, deleting an id that is already gone is a no-op, so undo/redo is
   idempotent; a duplicate id within one batch is rejected.
5. `rev` is monotonic per session and increments exactly once per accepted mutation batch; it is
   persisted on `sessions.rev` so restarts never regress it.
6. Every persisted mutation also bumps `scenes.updated_at`, in the same transaction as the rows
   and `sessions.rev`.
7. Deleting a scene cascades tokens/walls/lights/drawing/fog; assets are never deleted implicitly.
8. On a drawn scene the `drawing` walls always equal the floor's contour minus the stretches cut by
   doors, windows and one-way walls. Floor and walls change in the same revision.
9. A drawn scene has a square grid and no map image. Its cell size and offset are fixed while
   anything is carved; resizing the canvas crops or extends it and never stretches.
10. A new player's token is seated on floor when a drawn scene has any.

## 4. Wire contracts (shared Zod)

Screen-share state is not persisted: it lives on the room (`sharer` socket id) and ends with the
sharer's socket. Everything crossing the boundary is validated on **both** sides from
`packages/shared/src/events.ts`.

### Intents (client → server)

| Event | Payload | Role |
|---|---|---|
| `session:join` | `{ code, guestKey? }` | any |
| `token:move` | `{ id, x, y }` | owner / GM |
| `token:moveMany` | `{ moves: { id, x, y }[] }` (≤ 100) | owner / GM, one patch |
| `token:add` | `{ token }` | GM |
| `token:update` | `{ id, patch }` | owner (cosmetic) / GM |
| `token:remove` | `{ id }` | GM |
| `wall:save` | `{ wall }` | GM |
| `wall:remove` | `{ id }` | GM |
| `walls:batch` | `{ put: WallCreate[], del: id[] }` (≤ 500 total) | GM, one patch |
| `door:toggle` | `{ id, open }` | GM |
| `light:save` | `{ light }` | GM |
| `light:remove` | `{ id }` | GM |
| `scene:update` | `{ patch }` | GM |
| `map:draw` | `{ requestId, mode: carve \| fill, shape: rect \| brush }` | GM, drawn scenes; one patch |
| `map:undo` / `map:redo` / `map:clear` | `{}` | GM, drawn scenes |
| `fog:draw` | `{ requestId, mode: carve \| fill, shape: rect \| brush }` | GM, any scene; carve erases darkness, fill paints it back; answered with `map:done` |
| `fog:undo` / `fog:redo` / `fog:clear` | `{}` | GM |
| `member:kick` | `{ memberId }` | GM |
| `roll:request` | `{ requestId, formula, secret?, label? }` | any; own rate budget |
| `member:update` | `{ diceTheme }` | self |
| `combat:start` / `combat:end` / `combat:add` / `combat:remove` / `combat:set` | tokens, entries, values | GM |
| `combat:roll` | `{ entryId? , side?, modifier }` | owner of the entry, or GM (`side`: one roll for all foes) |
| `combat:next` / `combat:prev` | `{}` | next: GM or owner of the current turn; prev: GM |
| `chat:send` | `{ body (≤ 500), whisper }` | any; own rate budget |
| `handout:show` / `handout:hide` | `{ assetId, title }` / `{}` | GM |
| `share:start` / `share:stop` | `{}` | GM |
| `rtc:signal` | `{ to: socketId, data: offer \| answer \| ice }` | sharer ↔ one viewer; own rate budget |
| `drag:preview` | `{ id, x, y }` | owner / GM | *ephemeral* |
| `cursor` | `{ x, y }` | any | *ephemeral* |
| `measure` | `{ from, to }` | any | *ephemeral* |

### Server → client

| Event | Payload |
|---|---|
| `snapshot` | `{ rev, scene, tokens, walls, lights, members, isGm, selfMemberId, recentRolls, recentChat, state, drawing, fog }` |
| `patch` | `{ rev, ops: PatchOp[] }` |
| `presence` | `{ members }` |
| `roll:result` | `{ roll }` (an event, outside `rev`; secret rolls to GM + roller only) |
| `chat:message` | `{ message }` (whispers to the GM and the sender only) |
| `share:state` | `{ active, sharer }` (to everyone; also on join while a share is live) |
| `share:viewer` / `share:viewer-left` | `{ socketId, memberId? }` (to the sharer only) |
| `rtc:signal` | `{ from: socketId, data }` (relayed to one socket) |
| `map:done` | `{ requestId, changed }` (to the GM who drew; `changed: false` means no patch) |
| `host:status` | `{ online }` |
| `kicked` | `{ reason }` |
| `error` | `{ code, message }` |
| `drag:preview` / `cursor` / `measure` | relayed verbatim to everyone else |

`selfMemberId` tells a client which member row it is seated as; `isGm` drives the GM-only
controls and the dimmed-shadow view. A player has no cookie, so it authenticates sockets with
the member token and fetches map images as authenticated blobs.

### Patch ops

```ts
type PatchOp =
  | { op: 'put'; coll: 'tokens' | 'walls' | 'lights' | 'members' | 'scene' | 'session' | 'drawing' | 'fog'; id: string; data: unknown }
  | { op: 'del'; coll: 'tokens' | 'walls' | 'lights' | 'members'; id: string }
```

Applied atomically on the client. A patch is only applied when `rev === localRev + 1`; a gap,
duplicate or malformed payload leaves the state untouched and asks for a fresh snapshot.
Unknown collections therefore degrade to a resync instead of corrupting the mirror.

### Reconnect and resync

The client rejoins by emitting `session:join` with the session id. The server replies with a
full `snapshot` at the current `rev`, and the client replaces its mirror. Socket.IO reconnects
with backoff; a local disconnect (unmount, session ended) is not retried. The server sends
`kicked { reason }` before dropping sockets when a session ends or a newer one replaces it.

## 5. Asset pipeline

1. Upload is multipart, GM only, ≤ 50 MB.
2. `sharp` decodes to validate; anything that is not png/jpeg/webp is rejected (`415`).
3. Re-encode to WebP (EXIF and other metadata stripped) and record the resulting dimensions.
4. Hash bytes → `data/uploads/<sha256>.webp` (thumb and preview live beside it, keyed by hash).
5. Generate a 256 px thumbnail and a 2048 px preview; for maps over 4096 px also produce
   2048 px tiles plus a manifest JSON, to stay under GPU texture limits.
6. Insert the row; the same bytes uploaded twice reuse the file and both rows keep working.

Why re-encode: it removes EXIF, defuses malformed-image exploits, and gives predictable
decoding cost on tablets.

## 6. Persistence policy

| Data | When written |
|---|---|
| Campaigns, scenes, assets | Immediately on request |
| Auth sessions | On setup/login; deleted on logout or expiry |
| Session scene state | Immediately, one transaction per accepted patch batch |
| Rolls, chat | Immediately (ordered, low volume) |
| Members, presence | On join/leave, throttled `last_seen` (≤ 1/min) |
| Ephemeral events | Never |

Drag previews are ephemeral; only the commit at pointer-up becomes a persisted patch. SQLite is
local and synchronous, so one transaction per commit is cheaper and safer than a debounce that
can lose the last move. The same transaction writes the rows, bumps `sessions.rev` and touches
`scenes.updated_at`.

SQLite runs in WAL mode with `synchronous = NORMAL`: safe against process crashes, and a
`backup` script checkpoints before copying.

## 7. Migration policy

`drizzle-kit generate` produces timestamped SQL in `apps/server/drizzle/`. On boot the app
applies any unapplied files in lexical order inside a transaction and records them in
`_migrations`. No down-migrations: restore from backup instead. Backwards-compatible column
additions only; destructive changes ship as a new table + copy.

## 8. Campaign export format (Phase 9)

`GET /api/campaigns/:id/export` returns `<name>.vtt.zip`:

```
campaign.json                       { format: 'vtt-campaign', version: 1, exportedAt,
                                      campaign, assets[], scenes[], tokens[], walls[], lights[],
                                      drawings[] (absent in archives made before map drawing),
                                      fogs[] (absent in archives made before the eraser) }
files/uploads/<sha256>.webp         original (its name is its hash: verified on import)
files/uploads/<sha256>.preview.webp 2048 px preview, when the original is larger
files/thumbs/<sha256>.webp          256 px thumbnail
files/tiles/<sha256>/<col>_<row>.webp  tiles for maps over 4096 px
```

Sessions, members, invites, rolls and chat are table history and stay behind. Import creates a
new campaign with fresh ids for every row (so an archive can be imported next to its source),
drops token owners (seats belong to the old install), keeps files it already has, and appends
" (imported)" to a name that is taken. Archive limits: 500 MB upload, 20 000 entries, 200 MB per
entry, 2 GB expanded.
