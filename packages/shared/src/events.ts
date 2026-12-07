import { z } from 'zod'
import {
  ChatMessage,
  CombatSide,
  Light,
  LightCreate,
  Member,
  Point,
  RollResult,
  Scene,
  SessionState,
  ScenePatch,
  LIGHT_MAX_DURATION_MS,
  Token,
  TokenCreate,
  TokenPatch,
  Wall,
  WallCreate,
} from './entities'
import { Drawing, DrawMode, DrawShape, Fog } from './draw'

/**
 * Event contracts. Every payload is validated on both ends.
 *
 * Intents are requests, never state replacements: the server decides.
 * Ephemeral events (drag previews, cursors) carry no `rev` and are never persisted.
 */

export const PatchCollection = z.enum([
  'tokens',
  'walls',
  'lights',
  'members',
  'scene',
  'session',
  'drawing',
  'fog',
])
export type PatchCollection = z.infer<typeof PatchCollection>

export const PatchOp = z.discriminatedUnion('op', [
  z.object({ op: z.literal('put'), coll: PatchCollection, id: z.string(), data: z.unknown() }),
  z.object({
    op: z.literal('del'),
    coll: z.enum(['tokens', 'walls', 'lights', 'members']),
    id: z.string(),
  }),
])
export type PatchOp = z.infer<typeof PatchOp>

/**
 * Enough for the most intricate drawing the floor limits allow (2000 rings,
 * 20 000 points) to be cleared, undone or rebuilt as one revision.
 */
export const MAX_PATCH_OPS = 10_000

export const Patch = z.object({
  rev: z.number().int().nonnegative(),
  // May be empty: a player whose view a change does not touch still gets the
  // revision, so every client advances `rev` in lockstep.
  ops: z.array(PatchOp).max(MAX_PATCH_OPS),
})
export type Patch = z.infer<typeof Patch>

export const Snapshot = z.object({
  rev: z.number().int().nonnegative(),
  scene: Scene,
  tokens: z.array(Token),
  walls: z.array(Wall),
  lights: z.array(Light),
  members: z.array(Member),
  /** True when the recipient is the GM (drives the dimmed-shadow view). */
  isGm: z.boolean(),
  /** The member row this socket is seated as (GM or player). */
  selfMemberId: z.string(),
  /** Latest rolls this recipient may see, oldest first (secret ones only for the GM and roller). */
  recentRolls: z.array(RollResult).max(50).default([]),
  recentChat: z.array(ChatMessage).max(100).default([]),
  state: SessionState.default({ combat: null, handout: null }),
  /** The floor of a drawn scene; null when the scene shows an image. */
  drawing: Drawing.nullable().default(null),
  /** Where the GM erased the darkness. */
  fog: Fog.nullable().default(null),
  /** The server's clock when the snapshot was made; light timers run on it. */
  serverNow: z.number().int().optional(),
})
export type Snapshot = z.infer<typeof Snapshot>

/**
 * WebRTC signalling for screen share. The server relays these between the
 * sharing GM socket and one viewer socket; media never touches the server.
 */
export const RtcSignal = z.discriminatedUnion('type', [
  z.object({ type: z.literal('offer'), sdp: z.string().max(100_000) }),
  z.object({ type: z.literal('answer'), sdp: z.string().max(100_000) }),
  z.object({
    type: z.literal('ice'),
    candidate: z
      .object({
        candidate: z.string().max(2_000),
        sdpMid: z.string().max(64).nullable(),
        sdpMLineIndex: z.number().int().min(0).max(64).nullable(),
      })
      .nullable(),
  }),
])
export type RtcSignal = z.infer<typeof RtcSignal>

export const IntentPayloads = {
  'session:join': z.object({
    code: z.string().min(1).max(200),
    displayName: z.string().min(1).max(40).optional(),
    guestKey: z.string().min(8).max(128).optional(),
  }),
  'token:move': z.object({ id: z.string(), x: z.number(), y: z.number() }),
  /** A group drag: one patch, one `rev`, so other screens never see it half-done. */
  'token:moveMany': z.object({
    moves: z
      .array(z.object({ id: z.string(), x: z.number(), y: z.number() }))
      .min(1)
      .max(100),
  }),
  'token:add': z.object({ token: TokenCreate }),
  'token:update': z.object({ id: z.string(), patch: TokenPatch }),
  'token:remove': z.object({ id: z.string() }),
  /**
   * GM: relight a token's light for this long from now (also the reset to one
   * hour), or with `null` let it burn forever.
   */
  'token:lightTimer': z.object({
    id: z.string(),
    durationMs: z.number().int().positive().max(LIGHT_MAX_DURATION_MS).nullable(),
  }),
  'wall:save': z.object({ wall: WallCreate }),
  'wall:remove': z.object({ id: z.string() }),
  /**
   * Several wall changes as one patch: undo/redo, split, and multi-stroke
   * edits. Deleting an id that is already gone is a no-op, so an undo that
   * races another edit cannot wedge the history.
   */
  'walls:batch': z
    .object({
      put: z.array(WallCreate).max(500).default([]),
      del: z.array(z.string()).max(500).default([]),
    })
    .refine((batch) => batch.put.length + batch.del.length > 0, 'Empty wall batch.')
    .refine((batch) => batch.put.length + batch.del.length <= 500, 'Too many wall changes.'),
  'door:toggle': z.object({ id: z.string(), open: z.boolean() }),
  'light:save': z.object({ light: LightCreate }),
  'light:remove': z.object({ id: z.string() }),
  'scene:update': z.object({ patch: ScenePatch }),
  /**
   * One stroke on a drawn scene. The server works out the new floor and walls
   * and answers with `map:done` once the patch (if any) is out.
   */
  'map:draw': z.object({
    requestId: z.string().min(1).max(64),
    mode: DrawMode,
    shape: DrawShape,
  }),
  'map:undo': z.object({}),
  'map:redo': z.object({}),
  'map:clear': z.object({}),
  /**
   * One stroke of the GM's darkness eraser, on any scene: `carve` removes the
   * darkness for good, `fill` paints it back (over revealed hexes too).
   * Answered with `map:done`, like `map:draw`.
   */
  'fog:draw': z.object({
    requestId: z.string().min(1).max(64),
    mode: DrawMode,
    shape: DrawShape,
  }),
  'fog:undo': z.object({}),
  'fog:redo': z.object({}),
  /** Brings all the darkness back. */
  'fog:clear': z.object({}),
  /** GM reveals (or hides again) one hex cell of the current scene. */
  'fog:hex': z.object({
    col: z.number().int().min(-100000).max(100000),
    row: z.number().int().min(-100000).max(100000),
    revealed: z.boolean(),
  }),
  /** GM removes a player; their seat is refused for the rest of the session. */
  'member:kick': z.object({ memberId: z.string() }),
  /**
   * A roll. `requestId` is chosen by the client and makes the request
   * idempotent: resending it after a reconnect returns the stored roll.
   * `secret` rolls reach only the GM and the roller.
   */
  'roll:request': z.object({
    requestId: z.string().min(8).max(64),
    formula: z.string().min(1).max(120),
    secret: z.boolean().default(false),
    label: z.string().max(60).default(''),
    /**
     * Roll on a rules table instead: the server rolls the table's own dice and
     * adds the row it lands on. `formula` is then only the client's guess.
     */
    table: z.object({ path: z.string().min(1).max(500), id: z.string().min(1).max(80) }).optional(),
  }),
  /** GM starts or stops sharing their screen (desktop only). */
  'share:start': z.object({}),
  'share:stop': z.object({}),
  /** Relay a signalling message to one socket (sharer ↔ viewer only). */
  'rtc:signal': z.object({ to: z.string().min(1).max(64), data: RtcSignal }),
  /* combat (GM unless noted) */
  'combat:start': z.object({ tokenIds: z.array(z.string()).max(100) }),
  'combat:end': z.object({}),
  'combat:add': z.object({ tokenId: z.string() }),
  'combat:remove': z.object({ entryId: z.string() }),
  'combat:set': z.object({ entryId: z.string(), initiative: z.number().int().min(-20).max(60) }),
  /** Players roll for entries whose token they own; the GM rolls once for a whole side. */
  'combat:roll': z.object({
    entryId: z.string().optional(),
    side: CombatSide.optional(),
    modifier: z.number().int().min(-10).max(20).default(0),
  }),
  /** GM: any time. Owner of the current entry: "end my turn". */
  'combat:next': z.object({}),
  'combat:prev': z.object({}),
  /* chat */
  'chat:send': z.object({
    body: z.string().trim().min(1).max(500),
    whisper: z.boolean().default(false),
  }),
  /* handouts (GM) */
  'handout:show': z.object({ assetId: z.string(), title: z.string().max(80).default('') }),
  'handout:hide': z.object({}),
  /** A member changes their own seat settings. */
  'member:update': z.object({ diceTheme: z.string().max(40) }),
  // Ephemeral — never persisted, never part of `rev`.
  'drag:preview': z.object({ id: z.string(), x: z.number(), y: z.number() }),
  cursor: z.object({ x: z.number(), y: z.number() }),
  measure: z.object({ from: Point, to: Point }),
  ping: z.object({ at: z.number() }),
} as const

export const ServerEventPayloads = {
  snapshot: Snapshot,
  patch: Patch,
  presence: z.object({ members: z.array(Member) }),
  'roll:result': z.object({ roll: RollResult }),
  'chat:message': z.object({ message: ChatMessage }),
  /** Whether a screen share is live, and which socket is sending it. */
  'share:state': z.object({ active: z.boolean(), sharer: z.string().nullable() }),
  /** To the sharer: a viewer socket that needs an offer (new, or reconnected). */
  'share:viewer': z.object({ socketId: z.string(), memberId: z.string() }),
  /** To the sharer: a viewer socket went away; close its peer connection. */
  'share:viewer-left': z.object({ socketId: z.string() }),
  'rtc:signal': z.object({ from: z.string(), data: RtcSignal }),
  'host:status': z.object({ online: z.boolean() }),
  /** To the GM who drew: the stroke was handled. `changed` is false when it made no difference. */
  'map:done': z.object({ requestId: z.string(), changed: z.boolean() }),
  kicked: z.object({ reason: z.string() }),
  error: z.object({ code: z.string(), message: z.string() }),
  // Ephemeral relays.
  'drag:preview': z.object({ id: z.string(), x: z.number(), y: z.number(), memberId: z.string() }),
  cursor: z.object({ x: z.number(), y: z.number(), memberId: z.string() }),
  measure: z.object({ from: Point, to: Point, memberId: z.string() }),
  pong: z.object({ at: z.number(), serverAt: z.number() }),
} as const

export type IntentPayloadMap = {
  [K in keyof typeof IntentPayloads]: z.infer<(typeof IntentPayloads)[K]>
}
export type IntentName = keyof IntentPayloadMap

export type ServerEventPayloadMap = {
  [K in keyof typeof ServerEventPayloads]: z.infer<(typeof ServerEventPayloads)[K]>
}
export type ServerEventName = keyof ServerEventPayloadMap

/** Socket.IO typed maps. */
export type ClientToServerEvents = {
  [K in IntentName]: (payload: IntentPayloadMap[K]) => void
}
export type ServerToClientEvents = {
  [K in ServerEventName]: (payload: ServerEventPayloadMap[K]) => void
}

/** Ephemeral events are relayed, not validated for persistence. */
export const EPHEMERAL_INTENTS = ['drag:preview', 'cursor', 'measure'] as const
export type EphemeralIntent = (typeof EPHEMERAL_INTENTS)[number]

export const isEphemeral = (name: string): name is EphemeralIntent =>
  (EPHEMERAL_INTENTS as readonly string[]).includes(name)

export type ServerErrorCode =
  'unauthorized' | 'forbidden' | 'not_found' | 'invalid' | 'rate_limited' | 'rev_gap' | 'internal'

export const ServerError = z.object({
  code: z.string(),
  message: z.string(),
})
export type ServerError = z.infer<typeof ServerError>
