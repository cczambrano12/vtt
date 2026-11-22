# 03 — Data Model and Contracts

## 1. Relationship overview

```
campaigns ──< scenes ──< tokens
    │            ├──< walls
    │            ├──< lights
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
| map_asset_id | text FK → assets, nullable | |
| grid_type | text | `square` \| `hex` \| `none` |
| grid_size | real | px per cell |
| offset_x / offset_y | real | calibration offset in px |
| width / height | real | world size in px |
| ambient_light | real | 0..1, default 0 (dark) |
| created_at / updated_at | integer | |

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
| created_at | integer | |

One polyline row per drawn stroke; the lighting engine expands it into segments at load.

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

Token-attached lights live in `tokens.light` (no extra rows, no join on hot path).

### sessions
| Column | Type | Notes |
|---|---|---|
| id | text PK | |
| campaign_id | text FK | |
| scene_id | text FK | |
| status | text | `live` \| `ended` |
| created_at / ended_at | integer | |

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

Unique on `(session_id, guest_key)`, which is what makes a refresh reuse the same seat instead
of creating a duplicate member. The member token handed to the browser is a signed
`memberId.guestKey` pair, not a DB column.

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
`rolls(id, session_id, member_id, formula, results_json, total, secret, created_at)`
`chat_messages(id, session_id, member_id, body, roll_id, created_at)`

`secret` marks GM-only rolls; the server omits them from player patches.

### users
| Column | Type | Notes |
|---|---|---|
| id | text PK | |
| name | text, unique | GM display name |
| password_hash | text | `scrypt` with `N=32768, r=8, p=1` |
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
   `locked === false`.
2. Only `role === 'gm'` may add/remove tokens, draw walls, create lights, or change scenes.
3. Token position is clamped to `[0, scene.width] × [0, scene.height]`; `w/h` are clamped to
   sane ranges; `z` is an integer.
4. A door may only toggle `open`; its geometry never changes at runtime.
5. `rev` is monotonic per session and increments exactly once per accepted mutation batch.
6. Every persisted mutation also bumps `scenes.updated_at`.
7. Deleting a scene cascades tokens/walls/lights; assets are never deleted implicitly.

## 4. Wire contracts (shared Zod)

Everything crossing the boundary is validated on **both** sides from
`packages/shared/src/events.ts`.

### Intents (client → server)

| Event | Payload | Role |
|---|---|---|
| `session:join` | `{ code, guestKey? }` | any |
| `token:move` | `{ id, x, y }` | owner / GM |
| `token:add` | `{ token }` | GM |
| `token:update` | `{ id, patch }` | owner (cosmetic) / GM |
| `token:remove` | `{ id }` | GM |
| `wall:save` | `{ wall }` | GM |
| `wall:remove` | `{ id }` | GM |
| `door:toggle` | `{ id, open }` | GM |
| `light:save` | `{ light }` | GM |
| `light:remove` | `{ id }` | GM |
| `scene:update` | `{ patch }` | GM |
| `roll:request` | `{ formula, secret? }` | any |
| `drag:preview` | `{ id, x, y }` | owner / GM | *ephemeral* |
| `cursor` | `{ x, y }` | any | *ephemeral* |
| `measure` | `{ from, to }` | any | *ephemeral* |

### Server → client

| Event | Payload |
|---|---|
| `snapshot` | `{ rev, scene, tokens, walls, lights, members }` |
| `patch` | `{ rev, ops: PatchOp[] }` |
| `presence` | `{ members }` |
| `roll:result` | `{ roll }` |
| `host:status` | `{ online }` |
| `kicked` | `{ reason }` |
| `error` | `{ code, message }` |
| `drag:preview` / `cursor` / `measure` | relayed verbatim to everyone else |

### Patch ops

```ts
type PatchOp =
  | { op: 'put'; coll: 'tokens' | 'walls' | 'lights' | 'members' | 'scene'; id: string; data: unknown }
  | { op: 'del'; coll: 'tokens' | 'walls' | 'lights' | 'members'; id: string }
```

Applied atomically on the client. Unknown collection → request snapshot (forward compatibility).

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
| Session scene state | Debounced 500 ms + flush on exit |
| Rolls, chat | Immediately (ordered, low volume) |
| Members, presence | On join/leave, throttled `last_seen` (≤ 1/min) |
| Ephemeral events | Never |

SQLite runs in WAL mode with `synchronous = NORMAL`: safe against process crashes, and a
`backup` script checkpoints before copying.

## 7. Migration policy

`drizzle-kit generate` produces timestamped SQL in `apps/server/drizzle/`. On boot the app
applies any unapplied files in lexical order inside a transaction and records them in
`_migrations`. No down-migrations: restore from backup instead. Backwards-compatible column
additions only; destructive changes ship as a new table + copy.
