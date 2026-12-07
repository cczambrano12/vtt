import { recalibrated, type PatchOp, type Scene } from '@vtt/shared'
import { makeDrawing, drawingOp, resizeCanvasOps } from './drawing'
import { emptyFogHistory, recalibrateFogOps } from './fog'
import { LIGHT_SWEEP_MS, lightTimerOps } from './light-timers'
import { NO_SCALE, rescaleOps, type GridScale } from './rescale'
import { SessionRoom } from './room'
import { publish } from './visibility'
import type { VttIoServer } from './types'

/**
 * Process-local registry of rooms with connected sockets. Rooms are loaded on
 * demand and dropped when the last socket leaves; all state is already in
 * SQLite, so a reload rebuilds the room at the persisted `rev`.
 */
const rooms = new Map<string, SessionRoom>()
const PATCH_CHUNK = 900
let server: VttIoServer | null = null
let lightSweep: ReturnType<typeof setInterval> | null = null

export function setRealtimeServer(io: VttIoServer): void {
  server = io
  if (!lightSweep) {
    lightSweep = setInterval(() => sweepLightTimers(), LIGHT_SWEEP_MS)
    lightSweep.unref()
  }
}

/** Removes burnt-out token lights from every open room, in one patch per room. */
export function sweepLightTimers(now = Date.now()): void {
  if (!server) return
  for (const room of rooms.values()) {
    const ops = lightTimerOps(room.tokens.values(), now)
    if (ops.length > 0) publish(server, room, ops)
  }
}

export function getRoom(sessionId: string): SessionRoom | null {
  return rooms.get(sessionId) ?? null
}

export function getOrCreateRoom(sessionId: string): SessionRoom {
  const existing = rooms.get(sessionId)
  if (existing) return existing
  const room = SessionRoom.load(sessionId)
  rooms.set(sessionId, room)
  return room
}

export function dropRoom(sessionId: string, room: SessionRoom): void {
  if (rooms.get(sessionId) === room) rooms.delete(sessionId)
}

/**
 * Called when the GM ends a session over HTTP. Everyone is told why before the
 * sockets close, so clients stop reconnecting instead of looping on
 * `session_ended`.
 */
export function closeSessionRoom(sessionId: string, reason: string): void {
  const room = rooms.get(sessionId)
  if (!room || !server) return
  server.to(room.name).emit('kicked', { reason })
  server.in(room.name).disconnectSockets(true)
  rooms.delete(sessionId)
}

/**
 * Scene calibration lives on the HTTP side too (campaign editor). When the GM
 * changes it while a table is open, push the same patch shape the socket
 * intents use so clients stay at one revision. A new cell size rescales the
 * scene's tokens and lights in that same patch. Returns whether a live room
 * took the change (otherwise the caller rescales the stored rows).
 */
export function publishSceneUpdate(scene: Scene, gridScale: GridScale = NO_SCALE): boolean {
  if (!server) return false
  let live = false
  for (const room of rooms.values()) {
    if (room.scene.id !== scene.id) continue
    // The room's memory is the authority while it is open: rescale from it,
    // in the same patch (one revision) as the new calibration.
    const rescale = rescaleOps(room, gridScale)
    const ops: PatchOp[] = [{ op: 'put', coll: 'scene', id: scene.id, data: scene }, ...rescale]
    if (scene.mapKind === 'drawn') {
      if (!room.drawing) ops.push(drawingOp(makeDrawing(scene.id, [])))
      else if (room.scene.width !== scene.width || room.scene.height !== scene.height) {
        const content = {
          floor: room.drawing.rings,
          walls: room.walls.values(),
          tokens: room.tokens.values(),
          lights: room.lights.values(),
        }
        ops.push(...resizeCanvasOps(scene, content, rescale))
        // Earlier floors may reach outside the new canvas.
        room.drawHistory = { undo: [], redo: [] }
      }
    }
    if (recalibrated(room.scene, scene)) {
      ops.push(...recalibrateFogOps(room, scene, gridScale))
      room.fogHistory = emptyFogHistory()
    }
    // A large dungeon's walls go in consecutive, smaller revisions, the new
    // calibration first.
    for (let start = 0; start < ops.length; start += PATCH_CHUNK) {
      publish(server, room, ops.slice(start, start + PATCH_CHUNK))
    }
    live = true
  }
  return live
}

/**
 * Publishes `ops` to the open room of `sessionId`. Returns false when no room
 * is open, in which case the caller writes the rows itself.
 */
export function publishToSession(sessionId: string, ops: PatchOp[]): boolean {
  const room = rooms.get(sessionId)
  if (!room || !server) return false
  publish(server, room, ops)
  return true
}

/**
 * The session row points at another scene: the open room (if any) follows it,
 * and everyone gets a snapshot of their own in place of a patch.
 */
export function publishReload(sessionId: string): void {
  const room = rooms.get(sessionId)
  if (!room || !server) return
  room.reload()
  for (const [socketId, seat] of room.seatEntries()) {
    const socket = server.sockets.sockets.get(socketId)
    socket?.emit('snapshot', room.visibility.snapshotFor(room, seat.memberId, seat.role === 'gm'))
  }
  server.to(room.name).emit('presence', { members: room.presence() })
}

/** Deleting a scene cascades its sessions, so close any rooms still attached. */
export function closeRoomsForScene(sceneId: string, reason: string): void {
  if (!server) return
  for (const [sessionId, room] of rooms) {
    if (room.scene.id !== sceneId) continue
    server.to(room.name).emit('kicked', { reason })
    server.in(room.name).disconnectSockets(true)
    rooms.delete(sessionId)
  }
}
