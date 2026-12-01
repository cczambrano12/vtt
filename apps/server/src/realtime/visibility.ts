import {
  buildSegmentIndex,
  computeVisibility,
  hexKey,
  inRevealedHex,
  inRings,
  pointInPolygon,
  queryOccluders,
  tokenRadius,
  type PatchOp,
  type Point,
  type SegmentIndex,
  type SessionState,
  type Snapshot,
  type Wall,
} from '@vtt/shared'
import type { SessionRoom } from './room'
import type { VttIoServer } from './types'

/**
 * Server-side fog: players are only sent tokens they can see.
 *
 * The rules mirror the client's lighting exactly (doc 02 §5), with the same
 * shared geometry: a point is visible in ambient light ≥ 0.08, or well inside
 * (90 % of the radius) a light's visibility polygon; a player always sees
 * their own tokens. Light sources are static lights, token lights, and the
 * faint glow every player's own token has. Hex cells the GM revealed and the
 * area whose darkness they erased are always visible.
 *
 * Every client still receives every revision in order; a player's copy of a
 * patch just has token operations filtered, and tokens entering or leaving
 * their view arrive as puts and deletes. The GM gets everything.
 */

const VISIBLE_AMBIENT = 0.08
const VISIBLE_RADIUS = 0.9
const SELF_GLOW_SCALE = 1.25

type LightSource = { x: number; y: number; radius: number; intensity: number }

export class VisibilityTracker {
  private index: SegmentIndex = buildSegmentIndex([])
  private indexVersion = -1
  private readonly polygons = new Map<string, Point[]>()
  /** What each player member was last sent. */
  private readonly sent = new Map<string, Set<string>>()

  /** Token ids `memberId` can see right now. */
  visibleTo(room: SessionRoom, memberId: string): Set<string> {
    const tokens = [...room.tokens.values()]
    if (room.scene.ambientLight >= VISIBLE_AMBIENT) return new Set(tokens.map((token) => token.id))

    if (this.indexVersion !== room.wallsVersion) {
      this.index = buildSegmentIndex(room.walls.values())
      this.indexVersion = room.wallsVersion
      this.polygons.clear()
    }

    const lights: LightSource[] = []
    for (const light of room.lights.values()) {
      if (light.enabled) lights.push(light)
    }
    for (const token of tokens) {
      if (token.light?.enabled) {
        lights.push({
          x: token.x,
          y: token.y,
          radius: token.light.radius,
          intensity: token.light.intensity,
        })
      }
      if (token.ownerMemberId === memberId) {
        lights.push({
          x: token.x,
          y: token.y,
          radius: tokenRadius(token) * SELF_GLOW_SCALE,
          intensity: 0.6,
        })
      }
    }

    const { scene } = room
    const revealed = new Set(scene.revealedHexes.map(([col, row]) => hexKey(col, row)))
    const grid = {
      type: scene.gridType,
      size: scene.gridSize,
      offsetX: scene.offsetX,
      offsetY: scene.offsetY,
      orientation: scene.hexOrientation,
    }
    const visible = new Set<string>()
    for (const token of tokens) {
      if (
        token.ownerMemberId === memberId ||
        inRevealedHex(token, revealed, grid) ||
        inRings(room.fog.rings, token.x, token.y) ||
        this.lit(token, lights)
      ) {
        visible.add(token.id)
      }
    }
    return visible
  }

  private lit(point: Point, lights: LightSource[]): boolean {
    for (const light of lights) {
      if (light.intensity <= 0.05) continue
      if (Math.hypot(point.x - light.x, point.y - light.y) > light.radius * VISIBLE_RADIUS) continue
      if (pointInPolygon(point, this.polygon(light))) return true
    }
    return false
  }

  private polygon(light: LightSource): Point[] {
    const key = `${light.x}|${light.y}|${light.radius}`
    let polygon = this.polygons.get(key)
    if (!polygon) {
      polygon = computeVisibility(
        light,
        light.radius,
        queryOccluders(this.index, light, light.radius),
      )
      // Token lights move; keep the cache from growing across a long session.
      if (this.polygons.size > 512) this.polygons.clear()
      this.polygons.set(key, polygon)
    }
    return polygon
  }

  /** A snapshot as `memberId` may see it; records what they were sent. */
  snapshotFor(room: SessionRoom, memberId: string, isGm: boolean): Snapshot {
    const snapshot = room.snapshot(memberId, isGm)
    if (isGm) return snapshot
    const visible = this.visibleTo(room, memberId)
    this.sent.set(memberId, visible)
    return {
      ...snapshot,
      tokens: snapshot.tokens.filter((token) => visible.has(token.id)),
      walls: snapshot.walls.map(wallForPlayer),
      state: redactState(snapshot.state, room, visible),
    }
  }

  /** The ops of one revision, rewritten for a player. */
  opsFor(room: SessionRoom, memberId: string, ops: PatchOp[]): PatchOp[] {
    const before = this.sent.get(memberId) ?? new Set<string>()
    const after = this.visibleTo(room, memberId)
    const touched = new Set<string>()
    const out: PatchOp[] = []

    for (const op of ops) {
      if (op.coll === 'session' && op.op === 'put') {
        out.push({ ...op, data: redactState(op.data as SessionState, room, after) })
        continue
      }
      if (op.coll === 'walls' && op.op === 'put') {
        out.push({ ...op, data: wallForPlayer(op.data as Wall) })
        continue
      }
      if (op.coll !== 'tokens') {
        out.push(op)
        continue
      }
      touched.add(op.id)
      if (op.op === 'put') {
        if (after.has(op.id)) out.push(op)
        else if (before.has(op.id)) out.push({ op: 'del', coll: 'tokens', id: op.id })
      } else if (before.has(op.id)) {
        out.push(op)
      }
    }

    // Light moved, door opened, torch lit: tokens can enter or leave view
    // without being in the patch themselves.
    let changed = false
    for (const id of after) {
      if (before.has(id) || touched.has(id)) continue
      const token = room.tokens.get(id)
      if (token) {
        out.push({ op: 'put', coll: 'tokens', id, data: token })
        changed = true
      }
    }
    for (const id of before) {
      if (after.has(id) || touched.has(id)) continue
      out.push({ op: 'del', coll: 'tokens', id })
      changed = true
    }
    // Foe names in the combat tracker follow visibility too.
    if (changed && room.state.combat && !ops.some((op) => op.coll === 'session')) {
      out.push({
        op: 'put',
        coll: 'session',
        id: room.sessionId,
        data: redactState(room.state, room, after),
      })
    }

    this.sent.set(memberId, after)
    return out
  }

  /** Whether `memberId` was last sent this token (drag previews follow it). */
  wasSent(memberId: string, tokenId: string): boolean {
    return this.sent.get(memberId)?.has(tokenId) ?? false
  }

  forget(memberId: string): void {
    this.sent.delete(memberId)
  }
}

/**
 * A secret door as a player may know it: a plain wall while closed, an
 * ordinary open door once the GM opens it. The flag itself never leaves.
 */
export function wallForPlayer(wall: Wall): Wall {
  if (!wall.secret) return wall
  return wall.open ? { ...wall, secret: false } : { ...wall, kind: 'wall', secret: false }
}

/** Foes a player cannot see are listed, but not named. */
function redactState(state: SessionState, room: SessionRoom, visible: Set<string>): SessionState {
  if (!state.combat) return state
  return {
    ...state,
    combat: {
      ...state.combat,
      entries: state.combat.entries.map((entry) =>
        entry.side === 'foes' && entry.tokenId && !visible.has(entry.tokenId)
          ? { ...entry, name: 'Unseen foe', tokenId: null }
          : entry,
      ),
    },
  }
}

/**
 * Commits `ops` and sends each socket its own copy of the revision: the GM
 * everything, each player what they can see. Every client advances `rev`.
 */
export function publish(io: VttIoServer, room: SessionRoom, ops: PatchOp[]): number {
  const rev = room.commit(ops)
  const perMember = new Map<string, PatchOp[]>()
  for (const [socketId, seat] of room.seatEntries()) {
    const socket = io.sockets.sockets.get(socketId)
    if (!socket) continue
    if (seat.role === 'gm') {
      socket.emit('patch', { rev, ops })
      continue
    }
    let mine = perMember.get(seat.memberId)
    if (!mine) {
      mine = room.visibility.opsFor(room, seat.memberId, ops)
      perMember.set(seat.memberId, mine)
    }
    socket.emit('patch', { rev, ops: mine })
  }
  return rev
}
