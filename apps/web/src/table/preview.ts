/**
 * Ephemeral drag previews arrive at up to 30/s. They must not touch the zustand
 * store (that would re-render the whole table 30 times a second), so the socket
 * layer publishes them on this tiny bus and the Pixi stage subscribes directly.
 */

export type DragPreview = { id: string; x: number; y: number; at: number }

type Listener = (preview: DragPreview) => void

const listeners = new Set<Listener>()

export function onDragPreview(listener: Listener): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function emitDragPreview(preview: Omit<DragPreview, 'at'>): void {
  const payload: DragPreview = { ...preview, at: Date.now() }
  for (const listener of listeners) listener(payload)
}
