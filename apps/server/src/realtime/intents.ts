import {
  evaluateFormula,
  feetToPixels,
  firstBlockingWall,
  FormulaError,
  getSystem,
  IntentPayloads,
  parseFormula,
  type ChatMessage,
  type Combat,
  type CombatEntry,
  orderCombat,
  recalibrated,
  type RollResult,
  type SessionState,
  MAX_PATCH_OPS,
  PLAYER_LIGHT_MAX_FEET,
  newId,
  type PatchOp,
  type Scene,
  type ServerErrorCode,
  type Token,
  type Wall,
  type Light,
} from '@vtt/shared'
import { randomInt } from 'node:crypto'
import { and, eq } from 'drizzle-orm'
import type { FastifyBaseLogger } from 'fastify'
import type { z } from 'zod'
import { db } from '../db/client'
import {
  assets,
  lights as lightsTable,
  members as membersTable,
  chatMessages as chatTable,
  rolls as rollsTable,
  walls as wallsTable,
} from '../db/schema'
import { toRoll, type StoredRoll } from '../db/mappers'
import { findRollTable, outcomeOf, type RollTable } from '../rules/tables'
import { getVault } from '../rules/vault'
import { applyStroke, floorFits, type Floor } from '../mapping/floor'
import {
  canvasOf,
  derivedWallOps,
  DRAW_HISTORY_LIMIT,
  drawingOp,
  drawnSceneProblem,
  makeDrawing,
  resizeCanvasOps,
  withDerivedWalls,
} from './drawing'
import { IntentError } from './errors'
import {
  applyFogHex,
  applyFogStroke,
  emptyFogHistory,
  FOG_HISTORY_LIMIT,
  fogOp,
  makeFog,
  recalibrateFogOps,
  type FogHistory,
  type FogState,
} from './fog'
import { relitLight, timedLight } from './light-timers'
import type { DrawHistory, SessionRoom } from './room'
import { publish } from './visibility'
import type { SocketIdentity } from './identity'
import type { VttIoServer, VttSocket } from './types'

type WallInput = z.infer<(typeof IntentPayloads)['wall:save']>['wall']

export type IntentContext = {
  io: VttIoServer
  socket: VttSocket
  room: SessionRoom
  identity: SocketIdentity
  log: FastifyBaseLogger
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))

/** Simple fixed-window budget; enough to stop a stuck client flooding the room. */
function bucket(limit: number, windowMs: number): () => boolean {
  let start = Date.now()
  let used = 0
  return () => {
    const now = Date.now()
    if (now - start >= windowMs) {
      start = now
      used = 0
    }
    used += 1
    return used <= limit
  }
}

// What a player may change on a token they own: its look, its light, and its
// stats (HP and the rest of their own character).
const ROOM_MUTATION_KEYS = new Set(['name', 'rotation', 'conditions', 'light', 'stats'])

export function registerIntents(ctx: IntentContext): void {
  const { io, socket, room, identity, log } = ctx
  const isGm = identity.role === 'gm'
  const memberId = identity.memberId

  const persistentBudget = bucket(120, 10_000)
  const ephemeralBudget = bucket(50, 1_000)
  // Resync has its own budget: a client that hit the mutation limit must still
  // be able to fetch a snapshot and recover.
  const resyncBudget = bucket(10, 10_000)
  // Rolling has its own budget so a dice-happy table never starves edits.
  const rollBudget = bucket(20, 10_000)
  // ICE candidates come in bursts; signalling must not share the drag-preview budget.
  const rtcBudget = bucket(300, 10_000)

  const fail = (code: ServerErrorCode, message: string) => socket.emit('error', { code, message })

  const requireGm = (): void => {
    if (!isGm) throw new IntentError('forbidden', 'Only the GM can do that.')
  }

  const requireMemberId = (): string => {
    if (!memberId) throw new IntentError('unauthorized', 'You are not seated at this table.')
    return memberId
  }

  /** Validates an intent, enforces a rate budget, and turns errors into `error` events. */
  function on<K extends keyof typeof IntentPayloads>(
    name: K,
    handler: (payload: z.infer<(typeof IntentPayloads)[K]>) => void,
    budget: () => boolean = persistentBudget,
  ): void {
    const schema = IntentPayloads[name]
    socket.on(
      name as never,
      ((raw: unknown) => {
        if (!budget()) {
          fail('rate_limited', 'Slow down — too many updates.')
          return
        }

        const parsed = schema.safeParse(raw)
        if (!parsed.success) {
          fail('invalid', parsed.error.issues[0]?.message ?? 'Invalid payload.')
          return
        }

        try {
          handler(parsed.data as never)
        } catch (error) {
          if (error instanceof IntentError) {
            fail(error.code, error.message)
          } else {
            log.error({ err: error, intent: name }, 'intent failed')
            fail('internal', 'Something went wrong applying that change.')
          }
        }
      }) as never,
    )
  }

  function emitPatch(ops: PatchOp[]): void {
    // Each socket gets its own copy: players only see tokens they can see.
    publish(io, room, ops)
  }

  function assertAsset(assetId: string | null | undefined): void {
    if (!assetId) return
    const row = db.select().from(assets).where(eq(assets.id, assetId)).get()
    if (!row || row.campaignId !== room.campaignId) {
      throw new IntentError('invalid', 'That image does not belong to this campaign.')
    }
  }

  /**
   * A client may pre-assign an id (for undo/redo), but it must be new or belong
   * to this scene: an upsert on a foreign id would rewrite another scene's row.
   */
  function assertFreshId(
    id: string,
    known: boolean,
    table: typeof wallsTable | typeof lightsTable,
  ) {
    if (known) return
    const row = db.select({ id: table.id }).from(table).where(eq(table.id, id)).get()
    if (row) throw new IntentError('invalid', 'That id is already in use.')
  }

  function assertOwner(ownerMemberId: string | null | undefined): void {
    if (ownerMemberId && !room.members.has(ownerMemberId)) {
      throw new IntentError('invalid', 'That player is not seated at this table.')
    }
  }

  /* ------------------------------- tokens ------------------------------- */

  /**
   * Validates one move and returns the updated token, or null when it is a
   * no-op. Players may only move their own unlocked tokens and cannot cross a
   * wall that blocks movement; the GM is never blocked.
   */
  function planMove(id: string, x: number, y: number): Token | null {
    const token = room.tokens.get(id)
    if (!token) throw new IntentError('not_found', 'That token no longer exists.')

    if (!isGm) {
      if (token.locked) throw new IntentError('forbidden', 'That token is locked.')
      if (token.ownerMemberId !== memberId) {
        throw new IntentError('forbidden', 'That token belongs to another player.')
      }
    }

    const nextX = clamp(x, 0, room.scene.width)
    const nextY = clamp(y, 0, room.scene.height)
    if (Math.abs(nextX - token.x) < 0.01 && Math.abs(nextY - token.y) < 0.01) return null

    if (!isGm) {
      const wall = firstBlockingWall(
        { x: token.x, y: token.y },
        { x: nextX, y: nextY },
        room.walls.values(),
      )
      if (wall) {
        throw new IntentError(
          'forbidden',
          wall.kind === 'door' && !wall.secret ? 'That door is closed.' : 'A wall is in the way.',
        )
      }
    }

    return { ...token, x: nextX, y: nextY, updatedAt: Date.now() }
  }

  on('token:move', (payload) => {
    const next = planMove(payload.id, payload.x, payload.y)
    if (next) emitPatch([{ op: 'put', coll: 'tokens', id: next.id, data: next }])
  })

  on('token:moveMany', (payload) => {
    // Valid moves still commit when one is blocked, so a group drag past a
    // doorway moves everyone who fits; the blocked token is reported.
    const ops: PatchOp[] = []
    const seen = new Set<string>()
    let rejected: IntentError | null = null
    for (const move of payload.moves) {
      if (seen.has(move.id)) continue
      seen.add(move.id)
      try {
        const next = planMove(move.id, move.x, move.y)
        if (next) ops.push({ op: 'put', coll: 'tokens', id: next.id, data: next })
      } catch (error) {
        if (!(error instanceof IntentError)) throw error
        rejected ??= error
      }
    }
    if (ops.length > 0) emitPatch(ops)
    if (rejected) throw rejected
  })

  on('token:add', (payload) => {
    requireGm()
    assertOwner(payload.token.ownerMemberId)
    assertAsset(payload.token.assetId)

    const now = Date.now()
    const token: Token = {
      ...payload.token,
      id: newId('tok'),
      sceneId: room.scene.id,
      x: clamp(payload.token.x, 0, room.scene.width),
      y: clamp(payload.token.y, 0, room.scene.height),
      light: timedLight(null, payload.token.light, now),
      createdAt: now,
      updatedAt: now,
    }
    emitPatch([{ op: 'put', coll: 'tokens', id: token.id, data: token }])
  })

  on('token:update', (payload) => {
    const token = room.tokens.get(payload.id)
    if (!token) throw new IntentError('not_found', 'That token no longer exists.')

    if (!isGm) {
      if (token.ownerMemberId !== memberId) {
        throw new IntentError('forbidden', 'That token belongs to another player.')
      }
      if (token.locked) throw new IntentError('forbidden', 'That token is locked.')
      for (const key of Object.keys(payload.patch)) {
        if (!ROOM_MUTATION_KEYS.has(key)) {
          throw new IntentError('forbidden', 'You can only change your token’s appearance.')
        }
      }
      // A player's own light is capped at 60 ft so nobody floodlights the dungeon.
      const light = payload.patch.light
      if (light) {
        const grid = { type: room.scene.gridType, size: room.scene.gridSize }
        payload.patch.light = {
          ...light,
          radius: Math.min(light.radius, feetToPixels(PLAYER_LIGHT_MAX_FEET, grid)),
        }
      }
    }

    if (isGm) {
      if (payload.patch.ownerMemberId !== undefined) assertOwner(payload.patch.ownerMemberId)
      if (payload.patch.assetId !== undefined) assertAsset(payload.patch.assetId)
    }

    const now = Date.now()
    const next: Token = {
      ...token,
      ...payload.patch,
      id: token.id,
      sceneId: token.sceneId,
      createdAt: token.createdAt,
      updatedAt: now,
    }
    next.x = clamp(next.x, 0, room.scene.width)
    next.y = clamp(next.y, 0, room.scene.height)
    if (payload.patch.light !== undefined) {
      next.light = timedLight(token.light, payload.patch.light, now)
    }

    emitPatch([{ op: 'put', coll: 'tokens', id: token.id, data: next }])
  })

  on('token:lightTimer', (payload) => {
    requireGm()
    const token = room.tokens.get(payload.id)
    if (!token) throw new IntentError('not_found', 'That token no longer exists.')
    if (!token.light?.enabled) throw new IntentError('invalid', 'That token has no light.')
    const now = Date.now()
    const next: Token = {
      ...token,
      light: relitLight(token.light, payload.durationMs, now),
      updatedAt: now,
    }
    emitPatch([{ op: 'put', coll: 'tokens', id: token.id, data: next }])
  })

  on('token:remove', (payload) => {
    requireGm()
    if (!room.tokens.has(payload.id)) {
      throw new IntentError('not_found', 'That token no longer exists.')
    }
    emitPatch([{ op: 'del', coll: 'tokens', id: payload.id }])
  })

  /* -------------------------- walls and lights -------------------------- */

  /** Derived walls follow the drawing; an edit would be lost on the next stroke. */
  function assertManual(wall: Wall | undefined): void {
    if (wall?.source === 'drawing') {
      throw new IntentError('invalid', 'That wall belongs to the drawing.')
    }
  }

  /** Wall changes, with the drawing's contour re-cut around doors and windows. */
  function emitWalls(ops: PatchOp[]): void {
    const all = withDerivedWalls(room, ops)
    if (all.length > MAX_PATCH_OPS) {
      throw new IntentError('invalid', 'That changes too many walls at once.')
    }
    emitPatch(all)
  }

  function buildWall(input: WallInput, claimed: Set<string>): Wall {
    const id = input.id ?? newId('wal')
    if (claimed.has(id)) throw new IntentError('invalid', 'The same wall appears twice.')
    claimed.add(id)
    const existing = room.walls.get(id)
    assertManual(existing)
    if (input.id) assertFreshId(id, existing !== undefined, wallsTable)
    return {
      id,
      sceneId: room.scene.id,
      points: input.points,
      kind: input.kind,
      open: input.open,
      blocksLight: input.blocksLight,
      blocksMove: input.blocksMove,
      // Only a door can be secret.
      secret: input.kind === 'door' && input.secret,
      source: 'manual',
      createdAt: existing?.createdAt ?? Date.now(),
    }
  }

  on('wall:save', (payload) => {
    requireGm()
    const wall = buildWall(payload.wall, new Set())
    emitWalls([{ op: 'put', coll: 'walls', id: wall.id, data: wall }])
  })

  on('walls:batch', (payload) => {
    requireGm()
    const ops: PatchOp[] = []
    const claimed = new Set<string>()
    for (const id of new Set(payload.del)) {
      assertManual(room.walls.get(id))
      // Already gone is fine: undo/redo must be idempotent.
      if (room.walls.has(id)) ops.push({ op: 'del', coll: 'walls', id })
    }
    for (const input of payload.put) {
      const wall = buildWall(input, claimed)
      ops.push({ op: 'put', coll: 'walls', id: wall.id, data: wall })
    }
    if (ops.length > 0) emitWalls(ops)
  })

  on('wall:remove', (payload) => {
    requireGm()
    if (!room.walls.has(payload.id)) {
      throw new IntentError('not_found', 'That wall no longer exists.')
    }
    assertManual(room.walls.get(payload.id))
    emitWalls([{ op: 'del', coll: 'walls', id: payload.id }])
  })

  on('door:toggle', (payload) => {
    requireGm()
    const wall = room.walls.get(payload.id)
    if (!wall) throw new IntentError('not_found', 'That door no longer exists.')
    if (wall.kind !== 'door' && wall.kind !== 'window') {
      throw new IntentError('invalid', 'Only doors and windows can open.')
    }
    if (wall.open === payload.open) return
    emitPatch([{ op: 'put', coll: 'walls', id: wall.id, data: { ...wall, open: payload.open } }])
  })

  on('light:save', (payload) => {
    requireGm()
    const input = payload.light
    const id = input.id ?? newId('lit')
    const existing = room.lights.get(id)
    if (input.id) assertFreshId(id, existing !== undefined, lightsTable)
    const light: Light = {
      id,
      sceneId: room.scene.id,
      x: input.x,
      y: input.y,
      radius: input.radius,
      color: input.color,
      intensity: input.intensity,
      enabled: input.enabled,
      createdAt: existing?.createdAt ?? Date.now(),
    }
    emitPatch([{ op: 'put', coll: 'lights', id, data: light }])
  })

  on('light:remove', (payload) => {
    requireGm()
    if (!room.lights.has(payload.id)) {
      throw new IntentError('not_found', 'That light no longer exists.')
    }
    emitPatch([{ op: 'del', coll: 'lights', id: payload.id }])
  })

  /* -------------------------------- scene -------------------------------- */

  on('scene:update', (payload) => {
    requireGm()
    if (payload.patch.mapAssetId !== undefined) assertAsset(payload.patch.mapAssetId)

    const next: Scene = {
      ...room.scene,
      ...payload.patch,
      id: room.scene.id,
      campaignId: room.scene.campaignId,
      createdAt: room.scene.createdAt,
      updatedAt: Date.now(),
    }
    const problem = drawnSceneProblem(room.scene, next, room.drawing?.rings ?? [])
    if (problem) throw new IntentError('invalid', problem)
    const regridded = recalibrated(room.scene, next)
    if (regridded) next.revealedHexes = []
    const ops: PatchOp[] = [{ op: 'put', coll: 'scene', id: next.id, data: next }]
    const resized = room.scene.width !== next.width || room.scene.height !== next.height
    if (room.drawing && resized) {
      ops.push(
        ...resizeCanvasOps(next, {
          floor: room.drawing.rings,
          walls: room.walls.values(),
          tokens: room.tokens.values(),
          lights: room.lights.values(),
        }),
      )
      if (ops.length > MAX_PATCH_OPS) {
        throw new IntentError('invalid', 'That changes too many walls at once.')
      }
    }
    if (regridded) ops.push(...recalibrateFogOps(room, next, { x: 1, y: 1 }))
    emitPatch(ops)
    if (regridded) room.fogHistory = emptyFogHistory()
    // Earlier floors may reach outside the new canvas.
    if (room.drawing && resized) room.drawHistory = { undo: [], redo: [] }
  })

  /* ------------------------------- drawing ------------------------------- */

  function requireDrawing(): Floor {
    requireGm()
    if (!room.drawing) throw new IntentError('invalid', 'This scene is not a drawn map.')
    return room.drawing.rings
  }

  /** Commits a floor and the walls that follow from it as one revision. */
  function setFloor(floor: Floor, history: DrawHistory): void {
    if (!floorFits(floor)) {
      throw new IntentError('invalid', 'This map is too detailed to add more.')
    }
    const ops = [
      drawingOp(makeDrawing(room.scene.id, floor, history)),
      ...derivedWallOps(room.scene, floor, room.walls.values()),
    ]
    if (ops.length > MAX_PATCH_OPS) {
      throw new IntentError('invalid', 'That changes too many walls at once.')
    }
    emitPatch(ops)
    room.drawHistory = history
  }

  const remember = (floor: Floor): DrawHistory => ({
    undo: [...room.drawHistory.undo, floor].slice(-DRAW_HISTORY_LIMIT),
    redo: [],
  })

  on('map:draw', (payload) => {
    const floor = requireDrawing()
    const next = applyStroke(floor, payload.mode, payload.shape, canvasOf(room.scene))
    if (next) setFloor(next, remember(floor))
    socket.emit('map:done', { requestId: payload.requestId, changed: next !== null })
  })

  on('map:undo', () => {
    const floor = requireDrawing()
    const { undo, redo } = room.drawHistory
    const previous = undo[undo.length - 1]
    if (previous) setFloor(previous, { undo: undo.slice(0, -1), redo: [...redo, floor] })
  })

  on('map:redo', () => {
    const floor = requireDrawing()
    const { undo, redo } = room.drawHistory
    const next = redo[redo.length - 1]
    if (next) setFloor(next, { undo: [...undo, floor], redo: redo.slice(0, -1) })
  })

  on('map:clear', () => {
    const floor = requireDrawing()
    if (floor.length > 0) setFloor([], remember(floor))
  })

  /* --------------------------------- fog --------------------------------- */

  const fogState = (): FogState => ({ rings: room.fog.rings, hexes: room.scene.revealedHexes })

  function setFog(next: FogState, history: FogHistory): void {
    if (!floorFits(next.rings)) {
      throw new IntentError('invalid', 'The erased area is too detailed to add more.')
    }
    if (next.hexes.length > 20000) {
      throw new IntentError('invalid', 'Too many revealed cells.')
    }
    const ops: PatchOp[] = [fogOp(makeFog(room.scene.id, next.rings, history))]
    if (next.hexes !== room.scene.revealedHexes) {
      const scene: Scene = { ...room.scene, revealedHexes: next.hexes, updatedAt: Date.now() }
      ops.push({ op: 'put', coll: 'scene', id: scene.id, data: scene })
    }
    emitPatch(ops)
    room.fogHistory = history
  }

  const rememberFog = (state: FogState): FogHistory => ({
    undo: [...room.fogHistory.undo, state].slice(-FOG_HISTORY_LIMIT),
    redo: [],
  })

  on('fog:draw', (payload) => {
    requireGm()
    const state = fogState()
    const next = applyFogStroke(state, payload.mode, payload.shape, room.scene)
    if (next) setFog(next, rememberFog(state))
    socket.emit('map:done', { requestId: payload.requestId, changed: next !== null })
  })

  on('fog:undo', () => {
    requireGm()
    const { undo, redo } = room.fogHistory
    const previous = undo[undo.length - 1]
    if (previous) setFog(previous, { undo: undo.slice(0, -1), redo: [...redo, fogState()] })
  })

  on('fog:redo', () => {
    requireGm()
    const { undo, redo } = room.fogHistory
    const next = redo[redo.length - 1]
    if (next) setFog(next, { undo: [...undo, fogState()], redo: redo.slice(0, -1) })
  })

  on('fog:clear', () => {
    requireGm()
    const state = fogState()
    if (state.rings.length === 0 && state.hexes.length === 0) return
    setFog({ rings: [], hexes: [] }, rememberFog(state))
  })

  on('fog:hex', (payload) => {
    requireGm()
    if (room.scene.gridType !== 'hex') {
      throw new IntentError('invalid', 'Only hex grids can reveal cells.')
    }
    const state = fogState()
    const next = applyFogHex(state, payload.col, payload.row, payload.revealed, room.scene)
    if (next) setFog(next, rememberFog(state))
  })

  /* --------------------------------- dice --------------------------------- */

  /** Rolls on the server (the only source of truth for numbers) and stores the result. */
  function createRoll(
    memberId: string,
    parsed: ReturnType<typeof parseFormula>,
    label: string,
    secret: boolean,
    requestId: string = newId('req'),
    table: RollTable | null = null,
  ): RollResult {
    const die = (sides: number) => randomInt(1, sides + 1)
    const result = evaluateFormula(parsed, die)
    const outcome = table ? outcomeOf(table, result.total, die) : null
    const roll: RollResult = {
      id: newId('rol'),
      sessionId: room.sessionId,
      memberId,
      formula: parsed.text,
      label,
      ...(outcome ? { outcome } : {}),
      dice: result.dice,
      modifier: result.modifier,
      total: result.total,
      secret,
      theme: room.members.get(memberId)?.diceTheme ?? 'ruby',
      requestId,
      at: Date.now(),
    }
    const stored: StoredRoll = {
      dice: roll.dice,
      modifier: roll.modifier,
      label: roll.label,
      theme: roll.theme,
      ...(roll.outcome ? { outcome: roll.outcome } : {}),
    }
    db.insert(rollsTable)
      .values({
        id: roll.id,
        sessionId: roll.sessionId,
        memberId: roll.memberId,
        requestId: roll.requestId,
        formula: roll.formula,
        results: stored,
        total: roll.total,
        secret: roll.secret,
        createdAt: roll.at,
      })
      .run()
    return roll
  }

  function rulesTable(ref: { path: string; id: string }): RollTable {
    const vault = getVault(room.systemId)
    const doc = vault?.docs.get(ref.path)
    const table = vault && doc && (isGm || !doc.gmOnly) ? findRollTable(vault, doc, ref.id) : null
    if (!table) throw new IntentError('invalid', 'That table is not in the rules.')
    return table
  }

  /** Public rolls go to the room; secret ones to the GM's sockets and the roller's. */
  function deliverRoll(roll: RollResult): void {
    if (!roll.secret) {
      io.to(room.name).emit('roll:result', { roll })
      return
    }
    const targets = room.socketsWhere(
      (seat) => seat.role === 'gm' || seat.memberId === roll.memberId,
    )
    for (const id of targets) io.sockets.sockets.get(id)?.emit('roll:result', { roll })
  }

  on(
    'roll:request',
    (payload) => {
      const self = requireMemberId()

      // Idempotency: a request retried after a reconnect gets the stored roll
      // back instead of a second, different result.
      const existing = db
        .select()
        .from(rollsTable)
        .where(
          and(
            eq(rollsTable.sessionId, room.sessionId),
            eq(rollsTable.requestId, payload.requestId),
          ),
        )
        .get()
      if (existing) {
        if (existing.memberId !== self) throw new IntentError('invalid', 'That roll id is taken.')
        socket.emit('roll:result', { roll: toRoll(existing) })
        return
      }

      // A table roll uses the table's dice, from a document the roller may read.
      const table = payload.table ? rulesTable(payload.table) : null
      let parsed
      try {
        parsed = parseFormula(table ? table.formula : payload.formula)
      } catch (error) {
        if (error instanceof FormulaError) throw new IntentError('invalid', error.message)
        throw error
      }
      const label = payload.label.trim() || (table?.title.slice(0, 60) ?? '')
      deliverRoll(createRoll(self, parsed, label, payload.secret, payload.requestId, table))
    },
    rollBudget,
  )

  /* ----------------------------- screen share ----------------------------- */

  on('share:start', () => {
    requireGm()
    room.sharer = socket.id
    io.to(room.name).emit('share:state', { active: true, sharer: socket.id })
    // Everyone else seated now is a viewer that needs an offer.
    for (const [socketId, seat] of room.seatEntries()) {
      if (socketId !== socket.id) socket.emit('share:viewer', { socketId, memberId: seat.memberId })
    }
  })

  on('share:stop', () => {
    requireGm()
    if (room.sharer !== socket.id) return
    room.sharer = null
    io.to(room.name).emit('share:state', { active: false, sharer: null })
  })

  on(
    'rtc:signal',
    (payload) => {
      const sharer = room.sharer
      if (!sharer) throw new IntentError('invalid', 'No screen is being shared.')
      // Signalling only flows between the sharer and one viewer, never viewer ↔ viewer.
      const fromSharer = socket.id === sharer
      if (!fromSharer && payload.to !== sharer) {
        throw new IntentError('forbidden', 'You can only talk to the screen being shared.')
      }
      if (!room.hasSocket(payload.to)) return
      io.sockets.sockets
        .get(payload.to)
        ?.emit('rtc:signal', { from: socket.id, data: payload.data })
    },
    rtcBudget,
  )

  /* -------------------------------- combat -------------------------------- */

  const chatBudget = bucket(10, 10_000)

  function saveState(patch: Partial<SessionState>): void {
    const next: SessionState = { ...room.state, ...patch }
    emitPatch([{ op: 'put', coll: 'session', id: room.sessionId, data: next }])
  }

  function requireCombat(): Combat {
    if (!room.state.combat) throw new IntentError('invalid', 'No combat is running.')
    return room.state.combat
  }

  /**
   * Re-sorts entries into turn order. Before anyone has acted (round 1, first
   * turn) the top of the new order goes first; afterwards the entry that is
   * acting stays the current one.
   */
  function reorder(combat: Combat, entries: CombatEntry[]): Combat {
    const ordered = orderCombat(entries)
    if (combat.round === 1 && combat.turn === 0) return { ...combat, entries: ordered, turn: 0 }
    const current = combat.entries[combat.turn]?.id
    const turn = Math.max(
      0,
      ordered.findIndex((entry) => entry.id === current),
    )
    return { ...combat, entries: ordered, turn: Math.min(turn, Math.max(0, ordered.length - 1)) }
  }

  const entryFor = (token: Token): CombatEntry => ({
    id: newId('cbt'),
    tokenId: token.id,
    name: token.name,
    // A token a player controls fights with the party, whatever its kind.
    side: token.kind === 'pc' || token.ownerMemberId !== null ? 'party' : 'foes',
    initiative: null,
  })

  const ownsEntry = (entry: CombatEntry | undefined) =>
    entry?.tokenId !== null &&
    entry?.tokenId !== undefined &&
    room.tokens.get(entry.tokenId)?.ownerMemberId === memberId

  on('combat:start', (payload) => {
    requireGm()
    const tokens = payload.tokenIds
      .map((id) => room.tokens.get(id))
      .filter((token): token is Token => token !== undefined)
    if (tokens.length === 0) throw new IntentError('invalid', 'Pick the tokens that fight.')
    saveState({ combat: { round: 1, turn: 0, entries: orderCombat(tokens.map(entryFor)) } })
  })

  on('combat:end', () => {
    requireGm()
    saveState({ combat: null })
  })

  on('combat:add', (payload) => {
    requireGm()
    const combat = requireCombat()
    const token = room.tokens.get(payload.tokenId)
    if (!token) throw new IntentError('not_found', 'That token no longer exists.')
    if (combat.entries.some((entry) => entry.tokenId === token.id)) return
    saveState({ combat: reorder(combat, [...combat.entries, entryFor(token)]) })
  })

  on('combat:remove', (payload) => {
    requireGm()
    const combat = requireCombat()
    const index = combat.entries.findIndex((entry) => entry.id === payload.entryId)
    if (index < 0) return
    const entries = combat.entries.filter((entry) => entry.id !== payload.entryId)
    if (entries.length === 0) {
      saveState({ combat: null })
      return
    }
    const turn = index < combat.turn ? combat.turn - 1 : Math.min(combat.turn, entries.length - 1)
    saveState({ combat: { ...combat, entries, turn } })
  })

  on('combat:set', (payload) => {
    requireGm()
    const combat = requireCombat()
    const entries = combat.entries.map((entry) =>
      entry.id === payload.entryId ? { ...entry, initiative: payload.initiative } : entry,
    )
    saveState({ combat: reorder(combat, entries) })
  })

  on(
    'combat:roll',
    (payload) => {
      const self = requireMemberId()
      const combat = requireCombat()
      let targets: CombatEntry[]
      let label: string
      if (payload.side) {
        // Shadowdark: the GM rolls once for all the monsters.
        requireGm()
        targets = combat.entries.filter((entry) => entry.side === payload.side)
        label = payload.side === 'foes' ? 'Initiative: foes' : 'Initiative: party'
      } else {
        const entry = combat.entries.find((candidate) => candidate.id === payload.entryId)
        if (!entry) throw new IntentError('not_found', 'That combatant is gone.')
        if (!isGm && !ownsEntry(entry)) {
          throw new IntentError('forbidden', 'You can only roll for your own character.')
        }
        targets = [entry]
        label = `Initiative: ${entry.name}`
      }
      if (targets.length === 0) return
      const modifier = payload.modifier
      const formula = modifier ? `1d20${modifier > 0 ? '+' : ''}${modifier}` : '1d20'
      const roll = createRoll(self, parseFormula(formula), label, false)
      deliverRoll(roll)
      const ids = new Set(targets.map((entry) => entry.id))
      const entries = combat.entries.map((entry) =>
        ids.has(entry.id) ? { ...entry, initiative: roll.total } : entry,
      )
      saveState({ combat: reorder(combat, entries) })
    },
    rollBudget,
  )

  on('combat:next', () => {
    const combat = requireCombat()
    if (!isGm && !ownsEntry(combat.entries[combat.turn])) {
      throw new IntentError('forbidden', 'It is not your turn.')
    }
    const last = combat.turn >= combat.entries.length - 1
    saveState({
      combat: { ...combat, turn: last ? 0 : combat.turn + 1, round: combat.round + (last ? 1 : 0) },
    })
  })

  on('combat:prev', () => {
    requireGm()
    const combat = requireCombat()
    if (combat.turn > 0) saveState({ combat: { ...combat, turn: combat.turn - 1 } })
    else if (combat.round > 1) {
      saveState({ combat: { ...combat, round: combat.round - 1, turn: combat.entries.length - 1 } })
    }
  })

  /* ------------------------------ chat & handouts --------------------------- */

  on(
    'chat:send',
    (payload) => {
      const self = requireMemberId()
      const message: ChatMessage = {
        id: newId('msg'),
        sessionId: room.sessionId,
        memberId: self,
        body: payload.body,
        whisper: payload.whisper,
        at: Date.now(),
      }
      db.insert(chatTable)
        .values({
          id: message.id,
          sessionId: message.sessionId,
          memberId: message.memberId,
          body: message.body,
          whisper: message.whisper,
          createdAt: message.at,
        })
        .run()
      if (!message.whisper) {
        io.to(room.name).emit('chat:message', { message })
        return
      }
      for (const id of room.socketsWhere((seat) => seat.role === 'gm' || seat.memberId === self)) {
        io.sockets.sockets.get(id)?.emit('chat:message', { message })
      }
    },
    chatBudget,
  )

  on('handout:show', (payload) => {
    requireGm()
    assertAsset(payload.assetId)
    const row = db.select().from(assets).where(eq(assets.id, payload.assetId)).get()
    saveState({
      handout: {
        assetId: payload.assetId,
        title:
          payload.title.trim() || (row?.originalName ?? 'Handout').replace(/\.[a-z0-9]+$/i, ''),
        shownAt: Date.now(),
      },
    })
  })

  on('handout:hide', () => {
    requireGm()
    saveState({ handout: null })
  })

  /* ------------------------------- members -------------------------------- */

  on('member:update', (payload) => {
    const self = requireMemberId()
    const member = room.members.get(self)
    if (!member) throw new IntentError('not_found', 'You are not seated at this table.')
    const themes = getSystem(room.systemId).diceThemes
    if (!themes.some((theme) => theme.id === payload.diceTheme)) {
      throw new IntentError('invalid', 'Unknown dice theme.')
    }
    if (member.diceTheme === payload.diceTheme) return
    db.update(membersTable)
      .set({ diceTheme: payload.diceTheme })
      .where(eq(membersTable.id, self))
      .run()
    const next = { ...member, diceTheme: payload.diceTheme }
    room.upsertMember(next)
    emitPatch([{ op: 'put', coll: 'members', id: self, data: next }])
  })

  on('member:kick', (payload) => {
    requireGm()
    const target = room.members.get(payload.memberId)
    if (!target) throw new IntentError('not_found', 'That player is not at this table.')
    if (target.role === 'gm') throw new IntentError('invalid', 'The GM cannot be removed.')

    db.update(membersTable)
      .set({ bannedAt: Date.now() })
      .where(eq(membersTable.id, target.id))
      .run()
    room.members.delete(target.id)

    for (const socketId of room.socketsOf(target.id)) {
      const victim = io.sockets.sockets.get(socketId)
      if (!victim) continue
      victim.emit('kicked', { reason: 'The GM removed you from this table.' })
      victim.disconnect(true)
    }

    // Other clients drop the member from their mirror in rev order. Tokens the
    // player owned stay put; the GM can reassign them.
    emitPatch([{ op: 'del', coll: 'members', id: target.id }])
    io.to(room.name).emit('presence', { members: room.presence() })
  })

  /* ------------------------------- session -------------------------------- */

  on(
    'session:join',
    () => {
      // The handshake already joined a room; this is the client's resync path.
      socket.emit('snapshot', room.visibility.snapshotFor(room, requireMemberId(), isGm))
    },
    resyncBudget,
  )

  /* ------------------------------ ephemeral ------------------------------ */

  on(
    'drag:preview',
    (payload) => {
      // A preview reveals where a token is going: only to those who can see it.
      const relay = { ...payload, memberId: requireMemberId() }
      for (const [socketId, seat] of room.seatEntries()) {
        if (socketId === socket.id) continue
        if (seat.role !== 'gm' && !room.visibility.wasSent(seat.memberId, payload.id)) continue
        io.sockets.sockets.get(socketId)?.emit('drag:preview', relay)
      }
    },
    ephemeralBudget,
  )

  on(
    'cursor',
    (payload) => {
      socket.to(room.name).emit('cursor', { ...payload, memberId: requireMemberId() })
    },
    ephemeralBudget,
  )

  on(
    'measure',
    (payload) => {
      socket.to(room.name).emit('measure', { ...payload, memberId: requireMemberId() })
    },
    ephemeralBudget,
  )

  on('ping', (payload) => {
    socket.emit('pong', { at: payload.at, serverAt: Date.now() })
  })
}
