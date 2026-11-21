import type { FastifyInstance } from 'fastify'
import { Server } from 'socket.io'
import type { ClientToServerEvents, ServerToClientEvents } from '@vtt/shared'

export type SocketData = {
  memberId?: string
  sessionId?: string
}

export type VttIoServer = Server<
  ClientToServerEvents,
  ServerToClientEvents,
  Record<string, never>,
  SocketData
>

/**
 * Phase 0 wiring: proves the WebSocket path through Vite (dev) and Caddy (prod).
 * Phase 2 adds auth middleware, rooms, snapshots and patches here.
 */
export function attachRealtime(app: FastifyInstance): VttIoServer {
  const io: VttIoServer = new Server(app.server, {
    serveClient: false,
    path: '/socket.io',
    connectionStateRecovery: {
      maxDisconnectionDuration: 2 * 60 * 1000,
      skipMiddlewares: false,
    },
  })

  io.on('connection', (socket) => {
    app.log.info({ id: socket.id }, 'socket connected')
    socket.emit('host:status', { online: true })

    socket.on('ping', (payload) => {
      socket.emit('pong', { at: payload.at, serverAt: Date.now() })
    })

    socket.on('disconnect', (reason) => {
      app.log.info({ id: socket.id, reason }, 'socket disconnected')
    })
  })

  app.addHook('onClose', async () => {
    await io.close()
  })

  return io
}
