import { integer, index, real, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core'

/**
 * SQLite schema. JSON is stored as TEXT with `{ mode: 'json' }` so Drizzle
 * serialises it for us. Booleans are integers. Timestamps are epoch ms.
 */

const now = () => Date.now()

export const campaigns = sqliteTable('campaigns', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  systemId: text('system_id').notNull().default('shadowdark'),
  createdAt: integer('created_at').notNull().$defaultFn(now),
})

export const assets = sqliteTable(
  'assets',
  {
    id: text('id').primaryKey(),
    campaignId: text('campaign_id')
      .notNull()
      .references(() => campaigns.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(),
    originalName: text('original_name').notNull(),
    mime: text('mime').notNull(),
    bytes: integer('bytes').notNull(),
    sha256: text('sha256').notNull(),
    width: integer('width').notNull().default(0),
    height: integer('height').notNull().default(0),
    thumbPath: text('thumb_path'),
    previewPath: text('preview_path'),
    tileManifest: text('tile_manifest', { mode: 'json' }),
    createdAt: integer('created_at').notNull().$defaultFn(now),
  },
  (t) => [index('assets_campaign_idx').on(t.campaignId)],
)

export const scenes = sqliteTable(
  'scenes',
  {
    id: text('id').primaryKey(),
    campaignId: text('campaign_id')
      .notNull()
      .references(() => campaigns.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    sort: integer('sort').notNull().default(0),
    mapKind: text('map_kind').notNull().default('image'),
    mapAssetId: text('map_asset_id').references(() => assets.id, { onDelete: 'set null' }),
    gridType: text('grid_type').notNull().default('square'),
    hexOrientation: text('hex_orientation').notNull().default('pointy'),
    gridSize: real('grid_size').notNull().default(100),
    offsetX: real('offset_x').notNull().default(0),
    offsetY: real('offset_y').notNull().default(0),
    width: real('width').notNull().default(3000),
    height: real('height').notNull().default(2000),
    ambientLight: real('ambient_light').notNull().default(0),
    revealedHexes: text('revealed_hexes', { mode: 'json' })
      .$type<[number, number][]>()
      .notNull()
      .default([]),
    createdAt: integer('created_at').notNull().$defaultFn(now),
    updatedAt: integer('updated_at').notNull().$defaultFn(now),
  },
  (t) => [index('scenes_campaign_idx').on(t.campaignId)],
)

export const sessions = sqliteTable(
  'sessions',
  {
    id: text('id').primaryKey(),
    campaignId: text('campaign_id')
      .notNull()
      .references(() => campaigns.id, { onDelete: 'cascade' }),
    sceneId: text('scene_id')
      .notNull()
      .references(() => scenes.id, { onDelete: 'cascade' }),
    status: text('status').notNull().default('live'),
    /** Monotonic patch revision. Persisted so it never regresses across restarts. */
    rev: integer('rev').notNull().default(0),
    /** Combat tracker and the shown handout (`SessionState`), persisted with each change. */
    state: text('state', { mode: 'json' }).$type<unknown>().notNull().default({}),
    /** What the table left behind in scenes it has shown before, by scene id. Never sent to clients. */
    sceneStates: text('scene_states', { mode: 'json' })
      .$type<Record<string, { combat: unknown; seated: string[] }>>()
      .notNull()
      .default({}),
    createdAt: integer('created_at').notNull().$defaultFn(now),
    endedAt: integer('ended_at'),
  },
  (t) => [index('sessions_campaign_idx').on(t.campaignId)],
)

export const members = sqliteTable(
  'members',
  {
    id: text('id').primaryKey(),
    sessionId: text('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    role: text('role').notNull().default('player'),
    displayName: text('display_name').notNull(),
    color: text('color').notNull().default('#8ab4f8'),
    diceTheme: text('dice_theme').notNull().default('ruby'),
    guestKey: text('guest_key').notNull(),
    userId: text('user_id'),
    lastSeen: integer('last_seen').notNull().$defaultFn(now),
    /** Set when the GM kicks the member; the seat is refused from then on. */
    bannedAt: integer('banned_at'),
  },
  (t) => [
    index('members_session_idx').on(t.sessionId),
    uniqueIndex('members_session_guest_unique').on(t.sessionId, t.guestKey),
  ],
)

export const tokens = sqliteTable(
  'tokens',
  {
    id: text('id').primaryKey(),
    sceneId: text('scene_id')
      .notNull()
      .references(() => scenes.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    kind: text('kind').notNull().default('pc'),
    assetId: text('asset_id').references(() => assets.id, { onDelete: 'set null' }),
    x: real('x').notNull().default(0),
    y: real('y').notNull().default(0),
    w: real('w').notNull().default(100),
    h: real('h').notNull().default(100),
    rotation: real('rotation').notNull().default(0),
    z: integer('z').notNull().default(0),
    locked: integer('locked', { mode: 'boolean' }).notNull().default(false),
    ownerMemberId: text('owner_member_id'),
    stats: text('stats', { mode: 'json' })
      .$type<Record<string, number | string>>()
      .notNull()
      .default({}),
    conditions: text('conditions', { mode: 'json' }).$type<string[]>().notNull().default([]),
    light: text('light', { mode: 'json' }).$type<{
      enabled: boolean
      radius: number
      color: string
      intensity: number
      durationMs?: number | null
      expiresAt?: number | null
    } | null>(),
    createdAt: integer('created_at').notNull().$defaultFn(now),
    updatedAt: integer('updated_at').notNull().$defaultFn(now),
  },
  (t) => [index('tokens_scene_idx').on(t.sceneId), index('tokens_owner_idx').on(t.ownerMemberId)],
)

export const walls = sqliteTable(
  'walls',
  {
    id: text('id').primaryKey(),
    sceneId: text('scene_id')
      .notNull()
      .references(() => scenes.id, { onDelete: 'cascade' }),
    points: text('points', { mode: 'json' }).$type<[number, number][]>().notNull(),
    kind: text('kind').notNull().default('wall'),
    open: integer('open', { mode: 'boolean' }).notNull().default(false),
    blocksLight: integer('blocks_light', { mode: 'boolean' }).notNull().default(true),
    blocksMove: integer('blocks_move', { mode: 'boolean' }).notNull().default(true),
    secret: integer('secret', { mode: 'boolean' }).notNull().default(false),
    /** `drawing` walls are derived from the scene's floor. */
    source: text('source').notNull().default('manual'),
    createdAt: integer('created_at').notNull().$defaultFn(now),
  },
  (t) => [index('walls_scene_idx').on(t.sceneId)],
)

/** The floor of a drawn scene; no row means nothing is carved yet. */
export const drawings = sqliteTable('drawings', {
  sceneId: text('scene_id')
    .primaryKey()
    .references(() => scenes.id, { onDelete: 'cascade' }),
  rings: text('rings', { mode: 'json' }).$type<[number, number][][]>().notNull().default([]),
  updatedAt: integer('updated_at').notNull().$defaultFn(now),
})

/** Where the GM erased a scene's darkness; no row means nowhere. */
export const fogs = sqliteTable('fogs', {
  sceneId: text('scene_id')
    .primaryKey()
    .references(() => scenes.id, { onDelete: 'cascade' }),
  rings: text('rings', { mode: 'json' }).$type<[number, number][][]>().notNull().default([]),
  updatedAt: integer('updated_at').notNull().$defaultFn(now),
})

export const lights = sqliteTable(
  'lights',
  {
    id: text('id').primaryKey(),
    sceneId: text('scene_id')
      .notNull()
      .references(() => scenes.id, { onDelete: 'cascade' }),
    x: real('x').notNull(),
    y: real('y').notNull(),
    radius: real('radius').notNull(),
    color: text('color').notNull().default('#ffb45e'),
    intensity: real('intensity').notNull().default(0.9),
    enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
    createdAt: integer('created_at').notNull().$defaultFn(now),
  },
  (t) => [index('lights_scene_idx').on(t.sceneId)],
)

export const invites = sqliteTable(
  'invites',
  {
    id: text('id').primaryKey(),
    sessionId: text('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull(),
    codeCipher: text('code_cipher'),
    expiresAt: integer('expires_at').notNull(),
    uses: integer('uses').notNull().default(0),
    maxUses: integer('max_uses').notNull().default(1),
    revokedAt: integer('revoked_at'),
    createdAt: integer('created_at').notNull().$defaultFn(now),
  },
  (t) => [index('invites_session_idx').on(t.sessionId)],
)

export const rolls = sqliteTable(
  'rolls',
  {
    id: text('id').primaryKey(),
    sessionId: text('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    memberId: text('member_id').notNull(),
    requestId: text('request_id').notNull(),
    formula: text('formula').notNull(),
    results: text('results', { mode: 'json' }).$type<unknown>().notNull(),
    total: integer('total').notNull(),
    secret: integer('secret', { mode: 'boolean' }).notNull().default(false),
    createdAt: integer('created_at').notNull().$defaultFn(now),
  },
  (t) => [
    index('rolls_session_idx').on(t.sessionId),
    // A retried request (same client-chosen id) must find the stored roll.
    uniqueIndex('rolls_session_request_unique').on(t.sessionId, t.requestId),
  ],
)

export const chatMessages = sqliteTable(
  'chat_messages',
  {
    id: text('id').primaryKey(),
    sessionId: text('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    memberId: text('member_id').notNull(),
    body: text('body').notNull(),
    rollId: text('roll_id'),
    /** GM-only message (seen by the GM and the sender). */
    whisper: integer('whisper', { mode: 'boolean' }).notNull().default(false),
    createdAt: integer('created_at').notNull().$defaultFn(now),
  },
  (t) => [index('chat_session_idx').on(t.sessionId)],
)

export const users = sqliteTable('users', {
  id: text('id').primaryKey(),
  name: text('name').notNull().unique(),
  passwordHash: text('password_hash').notNull(),
  /** TOTP secret, sealed with the app secret; null when two-factor is off. */
  totpSecret: text('totp_secret'),
  /** A secret being enrolled, confirmed by the first valid code. */
  totpPending: text('totp_pending'),
  /** Last accepted time step: a code is never accepted twice. */
  totpLastStep: integer('totp_last_step'),
  createdAt: integer('created_at').notNull().$defaultFn(now),
})

/** Server-side GM login sessions. `id` is the SHA-256 of the cookie token. */
export const authSessions = sqliteTable(
  'auth_sessions',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: integer('created_at').notNull(),
    expiresAt: integer('expires_at').notNull(),
    lastSeen: integer('last_seen').notNull(),
  },
  (t) => [index('auth_sessions_user_idx').on(t.userId)],
)

/** Single-use TOTP recovery codes, stored as SHA-256 hashes. */
export const recoveryCodes = sqliteTable(
  'recovery_codes',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    codeHash: text('code_hash').notNull(),
    usedAt: integer('used_at'),
    createdAt: integer('created_at').notNull().$defaultFn(now),
  },
  (t) => [index('recovery_codes_user_idx').on(t.userId)],
)
