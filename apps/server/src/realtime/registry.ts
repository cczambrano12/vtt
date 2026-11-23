import { SessionRoom } from './room'
import type { VttIoServer } from './types'

/**
 * Process-local registry of rooms with connected sockets. Rooms are loaded on
 * demand and dropped when the last socket leaves; all state is already in
 * SQLite, so a reload rebuilds the room at the persisted `rev`.
 */
const rooms = new Map<string, SessionRoom>()
let server: VttIoServer | null = null

export function setRealtimeServer(io: VttIoServer): void {
  server = io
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
