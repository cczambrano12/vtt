import type { ClientToServerEvents, ServerToClientEvents } from '@vtt/shared'
import { io, type Socket } from 'socket.io-client'
import { useTableStore } from '../store/table'
import { emitDragPreview } from '../table/preview'

export type TableSocket = Socket<ServerToClientEvents, ClientToServerEvents>

let active: TableSocket | null = null

/** Map handshake failures to something a player can act on. */
function explainConnectError(message: string): string {
  if (message === 'session_ended') return 'The GM ended this session.'
  if (message === 'not_found') return 'This table no longer exists.'
  if (message === 'banned') return 'The GM removed you from this table.'
  if (message === 'unauthorized') {
    return 'Your seat is no longer valid. Ask the GM for a fresh invite.'
  }
  if (message === 'invalid') return 'The host rejected the connection. Reload and try again.'
  return 'Cannot reach the host. Retrying…'
}

export function connectTable(sessionId: string, memberToken?: string): TableSocket {
  disconnectTable()

  const store = useTableStore.getState()
  store.begin(sessionId)

  const socket: TableSocket = io({
    path: '/socket.io',
    withCredentials: true,
    reconnection: true,
    reconnectionDelay: 500,
    reconnectionDelayMax: 4000,
    auth: { sessionId, token: memberToken },
  })
  active = socket

  // One snapshot request at a time: a burst of out-of-order patches or errors
  // must not turn into a burst of full snapshots. The guard clears when a
  // snapshot lands, on reconnect, or after a timeout in case the reply is lost.
  let resyncTimer: ReturnType<typeof setTimeout> | null = null
  const clearResync = () => {
    if (resyncTimer) clearTimeout(resyncTimer)
    resyncTimer = null
  }
  // `quiet` keeps the live status and whatever message is showing: a resync
  // after a rejected intent must not replace "That door is closed." with
  // "Resyncing…".
  const resync = (quiet = false) => {
    if (!socket.connected || resyncTimer) return
    resyncTimer = setTimeout(clearResync, 3000)
    if (!quiet) useTableStore.getState().setStatus('reconnecting', 'Resyncing…')
    socket.emit('session:join', { code: sessionId })
  }

  socket.on('connect', () => {
    clearResync()
    useTableStore.getState().setStatus('live', null)
  })

  socket.io.on('reconnect_attempt', () => {
    useTableStore.getState().setStatus('reconnecting', null)
  })

  socket.on('disconnect', (reason) => {
    // A local disconnect is intentional (unmount or session end).
    if (reason === 'io client disconnect') return
    useTableStore.getState().setStatus('reconnecting', null)
  })

  socket.on('connect_error', (error) => {
    const message = error.message
    if (
      message === 'session_ended' ||
      message === 'not_found' ||
      message === 'unauthorized' ||
      message === 'banned'
    ) {
      useTableStore.getState().end(explainConnectError(message))
      socket.disconnect()
      return
    }
    useTableStore.getState().setStatus('offline', explainConnectError(message))
  })

  socket.on('snapshot', (snapshot) => {
    clearResync()
    try {
      useTableStore.getState().applySnapshot(snapshot)
    } catch {
      useTableStore.getState().setStatus('reconnecting', 'Received a malformed table state.')
      resync()
    }
  })

  socket.on('patch', (patch) => {
    const result = useTableStore.getState().applyPatch(patch)
    if (result === 'gap') resync()
  })

  socket.on('presence', ({ members }) => {
    useTableStore.getState().setPresence(members)
  })

  // Drag previews are cosmetic and ephemeral: they go straight to the canvas
  // bus so a 30/s pointer stream never re-renders the table UI.
  socket.on('drag:preview', ({ id, x, y }) => {
    emitDragPreview({ id, x, y })
  })

  socket.on('host:status', ({ online }) => {
    useTableStore.getState().setHostOnline(online)
  })

  socket.on('error', ({ message }) => {
    useTableStore.getState().noteProblem(message)
    // A rejected intent may have raced an optimistic move; snap back to truth.
    // The resync guard keeps this to one request in flight, so a rate-limited
    // client cannot ping-pong errors and snapshot requests with the server.
    resync(true)
  })

  socket.on('kicked', ({ reason }) => {
    useTableStore.getState().end(reason)
    socket.disconnect()
  })

  return socket
}

export function disconnectTable(): void {
  if (!active) return
  active.removeAllListeners()
  active.disconnect()
  active = null
}

/** Fire-and-forget intent. Returns false when the socket is not connected. */
export function sendIntent<K extends keyof ClientToServerEvents>(
  name: K,
  payload: Parameters<ClientToServerEvents[K]>[0],
): boolean {
  if (!active?.connected) return false
  // The generic overloads cannot be narrowed from a runtime key; the payload
  // was already checked by the caller's type.
  const socket = active as unknown as { emit: (event: string, data: unknown) => void }
  socket.emit(name, payload)
  return true
}
