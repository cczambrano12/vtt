import type { Member } from '@vtt/shared'
import { eq } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { Server } from 'socket.io'
import { db } from '../db/client'
import { toMember } from '../db/mappers'
import { members } from '../db/schema'
import { env } from '../env'
import { clientAddress, handshakeLimiter, isLoopback } from './handshake-limit'
import { SocketAuthError, resolveSocketIdentity } from './identity'
import { registerIntents } from './intents'
import { dropRoom, getOrCreateRoom, setRealtimeServer } from './registry'
import { ensureGmMember } from './room'
import type { SocketData, VttIoServer } from './types'

export type { SocketData }

export function attachRealtime(app: FastifyInstance): VttIoServer {
  const io: VttIoServer = new Server(app.server, {
    serveClient: false,
    path: '/socket.io',
    connectionStateRecovery: {
      maxDisconnectionDuration: 2 * 60 * 1000,
      skipMiddlewares: false,
    },
  })
  setRealtimeServer(io)

  // 30 handshakes per minute per address: plenty for reconnect backoff on a
  // flaky phone, useless for brute-forcing seat tokens.
  const allowHandshake = handshakeLimiter(env.isTest ? 10_000 : 30, 60_000)
  io.use((socket, next) => {
    const address = clientAddress(socket.request)
    if (!(env.rateLimitExemptLoopback && isLoopback(address)) && !allowHandshake(address)) {
      next(new Error('rate_limited'))
      return
    }
    try {
      socket.data.identity = resolveSocketIdentity(socket.request, socket.handshake.auth)
      next()
    } catch (error) {
      if (error instanceof SocketAuthError) {
        next(new Error(error.code))
        return
      }
      app.log.error({ err: error }, 'socket authentication failed')
      next(new Error('unauthorized'))
    }
  })

  io.on('connection', (socket) => {
    const identity = socket.data.identity
    if (!identity) {
      socket.disconnect(true)
      return
    }

    const member = seatMember(identity)
    if (!member) {
      socket.disconnect(true)
      return
    }

    // The intents layer always has a concrete seat, GM included.
    identity.memberId = member.id
    identity.displayName = member.displayName

    let room
    try {
      room = getOrCreateRoom(identity.sessionId)
    } catch (error) {
      app.log.warn({ err: error, sessionId: identity.sessionId }, 'could not open session room')
      socket.emit('error', { code: 'not_found', message: 'That table is no longer open.' })
      socket.disconnect(true)
      return
    }

    room.upsertMember(member)
    room.attach(socket.id, member.id)
    void socket.join(room.name)

    app.log.debug(
      { socket: socket.id, sessionId: room.sessionId, member: member.id, role: member.role },
      'socket joined table',
    )

    socket.emit('snapshot', room.visibility.snapshotFor(room, member.id, identity.role === 'gm'))
    io.to(room.name).emit('presence', { members: room.presence() })
    io.to(room.name).emit('host:status', { online: room.hasGm() })

    registerIntents({ io, socket, room, identity, log: app.log })

    // Joining (or rejoining) while a screen is shared: this socket is a viewer
    // the sharer has not met yet. The share itself keeps running.
    if (room.sharer && room.sharer !== socket.id) {
      socket.emit('share:state', { active: true, sharer: room.sharer })
      io.sockets.sockets
        .get(room.sharer)
        ?.emit('share:viewer', { socketId: socket.id, memberId: member.id })
    }

    socket.on('disconnect', (reason) => {
      room.detach(socket.id)
      touchMember(member.id)

      if (room.sharer === socket.id) {
        // The sharer left: stop the broadcast for everyone.
        room.sharer = null
        io.to(room.name).emit('share:state', { active: false, sharer: null })
      } else if (room.sharer) {
        io.sockets.sockets.get(room.sharer)?.emit('share:viewer-left', { socketId: socket.id })
      }

      if (room.size === 0) {
        dropRoom(room.sessionId, room)
        app.log.debug({ sessionId: room.sessionId }, 'room closed (empty)')
        return
      }

      io.to(room.name).emit('presence', { members: room.presence() })
      io.to(room.name).emit('host:status', { online: room.hasGm() })
      app.log.debug({ socket: socket.id, reason }, 'socket left table')
    })
  })

  app.addHook('onClose', async () => {
    await io.close()
  })

  return io
}

/** Ensures every socket maps to a persisted member row. */
function seatMember(identity: {
  role: 'gm' | 'player'
  sessionId: string
  userId: string | null
  memberId: string | null
  displayName: string
}): Member | null {
  if (identity.role === 'gm') {
    if (!identity.userId) return null
    return ensureGmMember(identity.sessionId, { id: identity.userId, name: identity.displayName })
  }

  if (!identity.memberId) return null
  const row = db.select().from(members).where(eq(members.id, identity.memberId)).get()
  if (!row || row.sessionId !== identity.sessionId) return null
  touchMember(row.id)
  return toMember(row)
}

function touchMember(memberId: string): void {
  db.update(members).set({ lastSeen: Date.now() }).where(eq(members.id, memberId)).run()
}
