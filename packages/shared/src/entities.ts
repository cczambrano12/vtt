import { z } from 'zod'

/**
 * Wire entities. These schemas are the contract between server and browser:
 * the server validates inbound payloads, the client validates snapshots and
 * patches. Keep them free of DB-only fields (password hashes, guest keys…).
 */

export const Role = z.enum(['gm', 'player', 'spectator'])
export type Role = z.infer<typeof Role>

export const GridType = z.enum(['square', 'hex', 'none'])
export type GridType = z.infer<typeof GridType>
/** Pointy-top hexes have a corner up; flat-top hexes have an edge up. */
export const HexOrientation = z.enum(['pointy', 'flat'])
export type HexOrientation = z.infer<typeof HexOrientation>
/** `image` scenes show an uploaded map; `drawn` ones are carved in the app (doc 07). */
export const MapKind = z.enum(['image', 'drawn'])
export type MapKind = z.infer<typeof MapKind>
export const TokenKind = z.enum(['pc', 'npc', 'monster', 'object'])
export const WallKind = z.enum(['wall', 'door', 'window', 'oneWay'])
/** Who owns a wall: the GM's wall tool, or the drawing (derived from its floor). */
export const WallSource = z.enum(['manual', 'drawing'])
export const AssetKind = z.enum(['map', 'token', 'handout'])
export const SessionStatus = z.enum(['live', 'ended'])

export const Point = z.object({ x: z.number(), y: z.number() })
export type Point = z.infer<typeof Point>

/** A hex cell as `[col, row]` (see `hexCenter`). */
export const HexCell = z.tuple([z.number().int(), z.number().int()])
export type HexCell = z.infer<typeof HexCell>

const HexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Expected #rrggbb')

export const Campaign = z.object({
  id: z.string(),
  name: z.string().min(1).max(120),
  description: z.string(),
  systemId: z.string(),
  createdAt: z.number().int(),
})
export type Campaign = z.infer<typeof Campaign>

export const Scene = z.object({
  id: z.string(),
  campaignId: z.string(),
  name: z.string().min(1).max(120),
  sort: z.number().int(),
  mapKind: MapKind.default('image'),
  mapAssetId: z.string().nullable(),
  gridType: GridType,
  /** Pixels per cell. */
  gridSize: z.number().positive(),
  /** Only used by hex grids. */
  hexOrientation: HexOrientation.default('pointy'),
  offsetX: z.number(),
  offsetY: z.number(),
  /** World size in pixels. */
  width: z.number().positive(),
  height: z.number().positive(),
  /** 0 = fully dark, 1 = fully lit. Default is dark (FR-9). */
  ambientLight: z.number().min(0).max(1),
  /**
   * Hex cells the GM revealed: always fully lit, whatever the lights say.
   * Only meaningful on hex grids; cleared when the grid is recalibrated.
   */
  revealedHexes: z.array(HexCell).max(20000).default([]),
  createdAt: z.number().int(),
  updatedAt: z.number().int(),
})
export type Scene = z.infer<typeof Scene>

/**
 * Revealed hexes change one cell at a time through `fog:hex`, never wholesale;
 * the map kind is chosen when the scene is made.
 */
export const ScenePatch = Scene.omit({
  id: true,
  campaignId: true,
  mapKind: true,
  revealedHexes: true,
  createdAt: true,
})
  .partial()
  // Without this the default would turn every patch that omits it into 'pointy'.
  .extend({ hexOrientation: HexOrientation.optional() })
export type ScenePatch = z.infer<typeof ScenePatch>

export const Asset = z.object({
  id: z.string(),
  campaignId: z.string(),
  kind: AssetKind,
  originalName: z.string(),
  mime: z.string(),
  bytes: z.number().int().nonnegative(),
  sha256: z.string(),
  width: z.number().int().nonnegative(),
  height: z.number().int().nonnegative(),
  hasThumb: z.boolean(),
  createdAt: z.number().int(),
})
export type Asset = z.infer<typeof Asset>

/** A token light burns for an hour unless the GM says otherwise. */
export const LIGHT_DEFAULT_DURATION_MS = 60 * 60_000
/** The last stretch of a light's life, over which it dims to nothing. */
export const LIGHT_FADE_MS = 5 * 60_000
export const LIGHT_MAX_DURATION_MS = 7 * 24 * 60 * 60_000

export const TokenLight = z.object({
  enabled: z.boolean(),
  /** World pixels. */
  radius: z.number().positive(),
  color: HexColor,
  intensity: z.number().min(0).max(1),
  /**
   * How long the light burns once lit, in ms; the GM may change it. Null: it
   * never burns out (GM's choice). Absent: a light from before timers existed.
   */
  durationMs: z.number().int().positive().max(LIGHT_MAX_DURATION_MS).nullable().optional(),
  /**
   * Server clock time (epoch ms) the light burns out and is removed. Set by the
   * server only; null or absent while the light is off.
   */
  expiresAt: z.number().int().nullable().optional(),
})
export type TokenLight = z.infer<typeof TokenLight>

/**
 * How bright a timed token light still is: 1 until its last five minutes, then
 * down to 0 as it burns out. Untimed lights stay at 1.
 */
export function lightFade(light: Pick<TokenLight, 'expiresAt'>, now: number): number {
  if (light.expiresAt == null) return 1
  const left = light.expiresAt - now
  if (left <= 0) return 0
  return left >= LIGHT_FADE_MS ? 1 : left / LIGHT_FADE_MS
}

export const Conditions = z.array(z.string().max(40)).max(40)

export const Stats = z.record(z.string().max(40), z.union([z.number(), z.string().max(200)]))

export const Token = z.object({
  id: z.string(),
  sceneId: z.string(),
  name: z.string().min(1).max(80),
  kind: TokenKind,
  assetId: z.string().nullable(),
  /** Centre of the token, in world pixels. */
  x: z.number(),
  y: z.number(),
  w: z.number().positive(),
  h: z.number().positive(),
  rotation: z.number(),
  z: z.number().int(),
  locked: z.boolean(),
  /** Only this member may move the token. Null = GM only. */
  ownerMemberId: z.string().nullable(),
  stats: Stats,
  conditions: Conditions,
  light: TokenLight.nullable(),
  createdAt: z.number().int(),
  updatedAt: z.number().int(),
})
export type Token = z.infer<typeof Token>

export const TokenCreate = Token.omit({
  id: true,
  sceneId: true,
  createdAt: true,
  updatedAt: true,
})
export type TokenCreate = z.infer<typeof TokenCreate>

export const TokenPatch = TokenCreate.partial()
export type TokenPatch = z.infer<typeof TokenPatch>

export const Wall = z.object({
  id: z.string(),
  sceneId: z.string(),
  /** Polyline in world pixels, at least two points. */
  points: z
    .array(z.tuple([z.number(), z.number()]))
    .min(2)
    .max(2000),
  kind: WallKind,
  open: z.boolean(),
  blocksLight: z.boolean(),
  blocksMove: z.boolean(),
  /**
   * A secret door: the GM sees a door, everyone else a plain wall until it
   * is opened. Only meaningful on doors; the server redacts it for players.
   */
  secret: z.boolean().default(false),
  /** Set by the server; a `drawing` wall only changes when the drawing does. */
  source: WallSource.default('manual'),
  createdAt: z.number().int(),
})
export type Wall = z.infer<typeof Wall>

/** Client-chosen ids must look like server ids (`wal_…`, `lit_…`). */
const ClientId = (prefix: string) =>
  z
    .string()
    .regex(new RegExp(`^${prefix}_[0-9a-f]{20}$`), `Expected a ${prefix}_ id`)
    .optional()

export const WallCreate = Wall.omit({
  id: true,
  sceneId: true,
  source: true,
  createdAt: true,
}).extend({ id: ClientId('wal') })
export type WallCreate = z.infer<typeof WallCreate>

export const Light = z.object({
  id: z.string(),
  sceneId: z.string(),
  x: z.number(),
  y: z.number(),
  radius: z.number().positive(),
  color: HexColor,
  intensity: z.number().min(0).max(1),
  enabled: z.boolean(),
  createdAt: z.number().int(),
})
export type Light = z.infer<typeof Light>

export const LightCreate = Light.omit({ id: true, sceneId: true, createdAt: true }).extend({
  id: ClientId('lit'),
})
export type LightCreate = z.infer<typeof LightCreate>

export const Member = z.object({
  id: z.string(),
  sessionId: z.string(),
  role: Role,
  displayName: z.string().min(1).max(40),
  color: HexColor,
  diceTheme: z.string().max(40),
  lastSeen: z.number().int(),
})
export type Member = z.infer<typeof Member>

export const Session = z.object({
  id: z.string(),
  campaignId: z.string(),
  sceneId: z.string(),
  status: SessionStatus,
  createdAt: z.number().int(),
  endedAt: z.number().int().nullable(),
})
export type Session = z.infer<typeof Session>

/* ------------------------------ session state ----------------------------- */

/** Shadowdark sides: the party, and everyone they are fighting. */
export const CombatSide = z.enum(['party', 'foes'])
export type CombatSide = z.infer<typeof CombatSide>

export const CombatEntry = z.object({
  id: z.string(),
  tokenId: z.string().nullable(),
  name: z.string().min(1).max(80),
  side: CombatSide,
  initiative: z.number().int().nullable(),
})
export type CombatEntry = z.infer<typeof CombatEntry>

export const Combat = z.object({
  round: z.number().int().min(1),
  /** Index into `entries`, which are kept in turn order. */
  turn: z.number().int().min(0),
  entries: z.array(CombatEntry).max(100),
})
export type Combat = z.infer<typeof Combat>

export const Handout = z.object({
  assetId: z.string(),
  title: z.string().max(80),
  shownAt: z.number().int(),
})
export type Handout = z.infer<typeof Handout>

/** Live, per-session state that is not part of the scene: combat and the shown handout. */
export const SessionState = z.object({
  combat: Combat.nullable().default(null),
  handout: Handout.nullable().default(null),
})
export type SessionState = z.infer<typeof SessionState>

export const ChatMessage = z.object({
  id: z.string(),
  sessionId: z.string(),
  memberId: z.string(),
  body: z.string().min(1).max(500),
  /** Only the GM (and the sender) see a whisper. */
  whisper: z.boolean(),
  at: z.number().int(),
})
export type ChatMessage = z.infer<typeof ChatMessage>

/** Turn order: highest initiative first, unrolled last, party before foes on ties. */
export function orderCombat(entries: readonly CombatEntry[]): CombatEntry[] {
  return [...entries].sort((a, b) => {
    if (a.initiative === null && b.initiative !== null) return 1
    if (b.initiative === null && a.initiative !== null) return -1
    if (a.initiative !== b.initiative) return (b.initiative ?? 0) - (a.initiative ?? 0)
    if (a.side !== b.side) return a.side === 'party' ? -1 : 1
    return a.name.localeCompare(b.name)
  })
}

/** Token footprint radius in world pixels (used by renderers and the server's visibility). */
export const tokenRadius = (token: { w: number; h: number }): number =>
  Math.max(token.w, token.h) / 2

export const RollDie = z.object({
  sides: z.number().int().min(2).max(1000),
  face: z.number().int().min(1),
  /** Rolled but not counted (the low die of an advantage roll). */
  dropped: z.boolean().default(false),
})
export type RollDie = z.infer<typeof RollDie>

export const RollResult = z.object({
  id: z.string(),
  sessionId: z.string(),
  memberId: z.string(),
  /** Normalised formula, e.g. `2d20kh1+3`. */
  formula: z.string(),
  /** What the roll is for ("Attack", "STR check"); may be empty. */
  label: z.string().max(60).default(''),
  /** A roll on a random table: the row it landed on. */
  outcome: z.string().max(400).optional(),
  dice: z.array(RollDie).min(1).max(100),
  modifier: z.number().int(),
  total: z.number().int(),
  secret: z.boolean(),
  /** Dice theme of the roller, so spectators see their colours. */
  theme: z.string(),
  /** Client-supplied idempotency key — a reconnect must not double-apply. */
  requestId: z.string(),
  at: z.number().int(),
})
export type RollResult = z.infer<typeof RollResult>
