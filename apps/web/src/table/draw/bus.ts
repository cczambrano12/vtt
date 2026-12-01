/**
 * Stroke answers from the socket to the stage. Like drag previews they bypass
 * the store: only the canvas cares.
 */

/** A request id the server answered, or null when every pending stroke is void. */
type Listener = (requestId: string | null) => void

const listeners = new Set<Listener>()

export function onStrokeSettled(listener: Listener): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function emitStrokeSettled(requestId: string | null): void {
  for (const listener of listeners) listener(requestId)
}
