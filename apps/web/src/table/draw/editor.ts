import {
  cellRect,
  freeRect,
  newId,
  type DrawMode,
  type DrawShape,
  type GridSpec,
  type IntentPayloadMap,
  type Point,
  type RectShape,
} from '@vtt/shared'

/**
 * The GM's drawing tool, without any rendering or sockets. The stage feeds it
 * world points; it keeps the stroke being drawn and the strokes the server has
 * not answered yet, and sends each finished stroke once. The geometry (merging
 * rooms, making walls) happens on the server, so nothing here is optimistic:
 * a finished stroke stays visible as a preview until `map:done` arrives.
 */

export type DrawModifiers = {
  /** Draw without snapping to the grid (Alt). */
  free: boolean
  /** Fill instead of carve, or the other way round, for this stroke (Shift). */
  invert: boolean
}

export type Stroke = { mode: DrawMode; shape: DrawShape }

/** What the stage draws: `pending` strokes are on their way to the server. */
export type Ghost = Stroke & { state: 'hover' | 'drawing' | 'pending' }

export type DrawEditorState = { mode: DrawMode }

export type DrawEditorOptions = {
  /** Sends a stroke; false when the table is offline. */
  send: (payload: IntentPayloadMap['map:draw']) => boolean
  /** Something visible changed. */
  onChange: () => void
}

/** A preview nobody answered (lost packet, reconnect) does not stay for ever. */
const PENDING_MS = 5000

export class DrawEditor {
  mode: DrawMode = 'carve'

  private grid: GridSpec = { type: 'square', size: 100, offsetX: 0, offsetY: 0 }
  private canvas = { width: 0, height: 0 }
  private modifiers: DrawModifiers = { free: false, invert: false }
  private stroke: { from: Point; to: Point } | null = null
  private hover: Point | null = null
  private readonly pending = new Map<string, Stroke & { timer: ReturnType<typeof setTimeout> }>()

  constructor(private readonly options: DrawEditorOptions) {}

  /* -------------------------------- inputs -------------------------------- */

  setScene(grid: GridSpec, width: number, height: number): void {
    this.grid = grid
    this.canvas = { width, height }
  }

  setMode(mode: DrawMode): void {
    if (this.mode === mode) return
    this.mode = mode
    this.options.onChange()
  }

  setModifiers(modifiers: DrawModifiers): void {
    const { free, invert } = this.modifiers
    if (free === modifiers.free && invert === modifiers.invert) return
    this.modifiers = { ...modifiers }
    if (this.stroke || this.hover) this.options.onChange()
  }

  setHover(world: Point | null): void {
    if (!world && !this.hover) return
    this.hover = world ? { x: world.x, y: world.y } : null
    this.options.onChange()
  }

  begin(world: Point): void {
    this.stroke = { from: { x: world.x, y: world.y }, to: { x: world.x, y: world.y } }
    this.options.onChange()
  }

  move(world: Point): void {
    if (!this.stroke) return
    this.stroke.to = { x: world.x, y: world.y }
    this.options.onChange()
  }

  /** Ends the stroke and sends it. False when there was nothing to send. */
  commit(): boolean {
    const stroke = this.current()
    this.stroke = null
    let sent = false
    if (stroke) {
      const requestId = newId('req')
      sent = this.options.send({ requestId, ...stroke })
      if (sent) {
        const timer = setTimeout(() => this.settle(requestId), PENDING_MS)
        this.pending.set(requestId, { ...stroke, timer })
      }
    }
    this.options.onChange()
    return sent
  }

  /** Esc, a second finger, a lost pointer: drops the stroke. False when idle. */
  cancel(): boolean {
    if (!this.stroke) return false
    this.stroke = null
    this.options.onChange()
    return true
  }

  /** The server handled this stroke. */
  settle(requestId: string): void {
    const entry = this.pending.get(requestId)
    if (!entry) return
    clearTimeout(entry.timer)
    this.pending.delete(requestId)
    this.options.onChange()
  }

  /** The server refused something, or the connection dropped: no preview is sure any more. */
  settleAll(): void {
    if (this.pending.size === 0) return
    for (const entry of this.pending.values()) clearTimeout(entry.timer)
    this.pending.clear()
    this.options.onChange()
  }

  destroy(): void {
    for (const entry of this.pending.values()) clearTimeout(entry.timer)
    this.pending.clear()
    this.stroke = null
    this.hover = null
  }

  /* -------------------------------- output -------------------------------- */

  get drawing(): boolean {
    return this.stroke !== null
  }

  state(): DrawEditorState {
    return { mode: this.mode }
  }

  /** The mode the next (or current) stroke uses, Shift included. */
  effectiveMode(): DrawMode {
    if (!this.modifiers.invert) return this.mode
    return this.mode === 'carve' ? 'fill' : 'carve'
  }

  ghosts(): Ghost[] {
    const ghosts: Ghost[] = [...this.pending.values()].map(({ mode, shape }) => ({
      mode,
      shape,
      state: 'pending',
    }))
    const current = this.current()
    if (current) ghosts.push({ ...current, state: 'drawing' })
    else if (!this.stroke && this.hover && !this.modifiers.free) {
      const shape = this.clip(cellRect(this.hover, this.hover, this.grid))
      if (shape) ghosts.push({ mode: this.effectiveMode(), shape, state: 'hover' })
    }
    return ghosts
  }

  private current(): Stroke | null {
    if (!this.stroke) return null
    const { from, to } = this.stroke
    const rect = this.modifiers.free ? freeRect(from, to) : cellRect(from, to, this.grid)
    const shape = rect && this.clip(rect)
    return shape ? { mode: this.effectiveMode(), shape } : null
  }

  /** The part of a rectangle on the canvas, or null when it is all outside. */
  private clip(rect: RectShape): RectShape | null {
    const left = Math.max(0, rect.x)
    const top = Math.max(0, rect.y)
    const w = Math.min(this.canvas.width, rect.x + rect.w) - left
    const h = Math.min(this.canvas.height, rect.y + rect.h) - top
    return w > 0.01 && h > 0.01 ? { type: 'rect', x: left, y: top, w, h } : null
  }
}
