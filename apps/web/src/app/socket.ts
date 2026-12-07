import {
  parseFormula,
  randomToken,
  type ClientToServerEvents,
  type IntentPayloadMap,
  type ServerToClientEvents,
} from '@vtt/shared'
import { t } from '../i18n'
import { localizeFormulaError, localizeServerMessage } from '../i18n/localize'
import { playRoll } from '../dice/player'
import { useDice } from '../dice/state'
import { attachShare, detachShare } from '../share/session'
import { io, type Socket } from 'socket.io-client'
import { useTableStore } from '../store/table'
import { emitStrokeSettled } from '../table/draw/bus'
import { emitDragPreview } from '../table/preview'

export type TableSocket = Socket<ServerToClientEvents, ClientToServerEvents>

let active: TableSocket | null = null

/**
 * Roll requests not yet answered, by request id. They are resent after a
 * reconnect; the server answers a repeated id with the stored roll, so a roll
 * made while the Wi-Fi blinked resolves exactly once.
 */
const pendingRolls = new Map<string, IntentPayloadMap['roll:request'] & { at: number }>()
const PENDING_TTL_MS = 60_000

function resendPendingRolls(socket: TableSocket): void {
  const now = Date.now()
  for (const [id, request] of pendingRolls) {
    if (now - request.at > PENDING_TTL_MS) {
      pendingRolls.delete(id)
      continue
    }
    const { at: _at, ...payload } = request
    socket.emit('roll:request', payload)
  }
}

/** Map handshake failures to something a player can act on. */
function explainConnectError(message: string): string {
  if (message === 'session_ended') return t('conn.session_ended')
  if (message === 'not_found') return t('conn.not_found')
  if (message === 'banned') return t('conn.banned')
  if (message === 'unauthorized') return t('conn.unauthorized')
  if (message === 'invalid') return t('conn.invalid')
  return t('conn.unreachable')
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
  attachShare(socket, memberToken)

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
    if (!quiet) useTableStore.getState().setStatus('reconnecting', t('conn.resyncing'))
    socket.emit('session:join', { code: sessionId })
  }

  socket.on('connect', () => {
    clearResync()
    useTableStore.getState().setStatus('live', null)
    resendPendingRolls(socket)
  })

  socket.io.on('reconnect_attempt', () => {
    useTableStore.getState().setStatus('reconnecting', null)
  })

  socket.on('disconnect', (reason) => {
    // A local disconnect is intentional (unmount or session end).
    emitStrokeSettled(null)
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
      // History is shown as-is; only rolls that arrive live are animated.
      useDice.getState().revealAll(snapshot.recentRolls.map((roll) => roll.id))
    } catch {
      useTableStore.getState().setStatus('reconnecting', t('conn.malformed'))
      resync()
    }
  })

  socket.on('patch', (patch) => {
    const result = useTableStore.getState().applyPatch(patch)
    if (result === 'gap') resync()
  })

  socket.on('roll:result', ({ roll }) => {
    pendingRolls.delete(roll.requestId)
    let fresh = false
    try {
      fresh = useTableStore.getState().addRoll(roll)
    } catch {
      return
    }
    if (!fresh) return
    // The card appears when the dice land, not before.
    void playRoll(roll).then(() => useDice.getState().reveal(roll.id))
  })

  socket.on('chat:message', ({ message }) => {
    try {
      useTableStore.getState().addChat(message)
    } catch {
      /* a malformed message is dropped, not fatal */
    }
  })

  socket.on('presence', ({ members }) => {
    useTableStore.getState().setPresence(members)
  })

  // Drag previews are cosmetic and ephemeral: they go straight to the canvas
  // bus so a 30/s pointer stream never re-renders the table UI.
  socket.on('drag:preview', ({ id, x, y }) => {
    emitDragPreview({ id, x, y })
  })

  socket.on('map:done', ({ requestId }) => emitStrokeSettled(requestId))

  socket.on('host:status', ({ online }) => {
    useTableStore.getState().setHostOnline(online)
  })

  socket.on('error', ({ code, message }) => {
    emitStrokeSettled(null)
    useTableStore.getState().noteProblem(localizeServerMessage(message, code))
    // A rejected intent may have raced an optimistic move; snap back to truth.
    // The resync guard keeps this to one request in flight, so a rate-limited
    // client cannot ping-pong errors and snapshot requests with the server.
    resync(true)
  })

  socket.on('kicked', ({ reason }) => {
    useTableStore.getState().end(localizeServerMessage(reason))
    socket.disconnect()
  })

  return socket
}

export function disconnectTable(): void {
  if (!active) return
  detachShare()
  active.removeAllListeners()
  active.disconnect()
  active = null
}

/**
 * Asks the server for a roll. The formula is checked locally first so a typo
 * gets an instant message instead of a round trip. Returns the request id, or
 * an error message.
 */
export function requestRoll(input: {
  formula: string
  secret?: boolean
  label?: string
  /** A rules table to roll on; the server uses the table's dice. */
  table?: { path: string; id: string }
}): { requestId: string } | { error: string } {
  try {
    parseFormula(input.formula)
  } catch (error) {
    return {
      error: error instanceof Error ? localizeFormulaError(error.message) : t('formula.generic'),
    }
  }
  const request = {
    requestId: `req_${randomToken(10)}`,
    formula: input.formula,
    secret: input.secret ?? false,
    label: (input.label ?? '').slice(0, 60),
    ...(input.table ? { table: input.table } : {}),
  }
  pendingRolls.set(request.requestId, { ...request, at: Date.now() })
  // Offline is fine: the request waits and goes out on reconnect.
  sendIntent('roll:request', request)
  return { requestId: request.requestId }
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
