import {
  IntentPayloads,
  newId,
  type PatchOp,
  type Scene,
  type ServerErrorCode,
  type Token,
  type Wall,
  type Light,
} from '@vtt/shared'
import { eq } from 'drizzle-orm'
import type { FastifyBaseLogger } from 'fastify'
import type { z } from 'zod'
import { db } from '../db/client'
import { assets, lights as lightsTable, walls as wallsTable } from '../db/schema'
import { IntentError } from './errors'
import type { SessionRoom } from './room'
import type { SocketIdentity } from './identity'
import type { VttIoServer, VttSocket } from './types'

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

const ROOM_MUTATION_KEYS = new Set(['name', 'rotation', 'conditions', 'light'])

export function registerIntents(ctx: IntentContext): void {
  const { io, socket, room, identity, log } = ctx
  const isGm = identity.role === 'gm'
  const memberId = identity.memberId

  const persistentBudget = bucket(120, 10_000)
  const ephemeralBudget = bucket(50, 1_000)
  // Resync has its own budget: a client that hit the mutation limit must still
  // be able to fetch a snapshot and recover.
  const resyncBudget = bucket(10, 10_000)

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
    const rev = room.commit(ops)
    io.to(room.name).emit('patch', { rev, ops })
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

  on('token:move', (payload) => {
    const token = room.tokens.get(payload.id)
    if (!token) throw new IntentError('not_found', 'That token no longer exists.')

    if (!isGm) {
      if (token.locked) throw new IntentError('forbidden', 'That token is locked.')
      if (token.ownerMemberId !== memberId) {
        throw new IntentError('forbidden', 'That token belongs to another player.')
      }
    }

    const x = clamp(payload.x, 0, room.scene.width)
    const y = clamp(payload.y, 0, room.scene.height)
    if (Math.abs(x - token.x) < 0.01 && Math.abs(y - token.y) < 0.01) return

    const next: Token = { ...token, x, y, updatedAt: Date.now() }
    emitPatch([{ op: 'put', coll: 'tokens', id: token.id, data: next }])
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
    }

    if (isGm) {
      if (payload.patch.ownerMemberId !== undefined) assertOwner(payload.patch.ownerMemberId)
      if (payload.patch.assetId !== undefined) assertAsset(payload.patch.assetId)
    }

    const next: Token = {
      ...token,
      ...payload.patch,
      id: token.id,
      sceneId: token.sceneId,
      createdAt: token.createdAt,
      updatedAt: Date.now(),
    }
    next.x = clamp(next.x, 0, room.scene.width)
    next.y = clamp(next.y, 0, room.scene.height)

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

  on('wall:save', (payload) => {
    requireGm()
    const input = payload.wall
    const id = input.id ?? newId('wal')
    const existing = room.walls.get(id)
    if (input.id) assertFreshId(id, existing !== undefined, wallsTable)
    const wall: Wall = {
      id,
      sceneId: room.scene.id,
      points: input.points,
      kind: input.kind,
      open: input.open,
      blocksLight: input.blocksLight,
      blocksMove: input.blocksMove,
      createdAt: existing?.createdAt ?? Date.now(),
    }
    emitPatch([{ op: 'put', coll: 'walls', id, data: wall }])
  })

  on('wall:remove', (payload) => {
    requireGm()
    if (!room.walls.has(payload.id)) {
      throw new IntentError('not_found', 'That wall no longer exists.')
    }
    emitPatch([{ op: 'del', coll: 'walls', id: payload.id }])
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
    emitPatch([{ op: 'put', coll: 'scene', id: next.id, data: next }])
  })

  /* ------------------------------- session -------------------------------- */

  on(
    'session:join',
    () => {
      // The handshake already joined a room; this is the client's resync path.
      socket.emit('snapshot', room.snapshot(requireMemberId(), isGm))
    },
    resyncBudget,
  )

  /* ------------------------------ ephemeral ------------------------------ */

  on(
    'drag:preview',
    (payload) => {
      socket.to(room.name).emit('drag:preview', { ...payload, memberId: requireMemberId() })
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
