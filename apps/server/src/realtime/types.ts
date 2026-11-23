import type { ClientToServerEvents, ServerToClientEvents } from '@vtt/shared'
import type { Server, Socket } from 'socket.io'
import type { SocketIdentity } from './identity'

export type SocketData = {
  identity?: SocketIdentity
}

export type VttIoServer = Server<
  ClientToServerEvents,
  ServerToClientEvents,
  Record<string, never>,
  SocketData
>

export type VttSocket = Socket<
  ClientToServerEvents,
  ServerToClientEvents,
  Record<string, never>,
  SocketData
>
