import {
  brushShape,
  cellPitch,
  cellRect,
  clamp,
  distance,
  freeRect,
  newId,
  simplifyPath,
  type BrushShape,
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

/** Squares snap to the grid; circles are a free brush. */
export type DrawTool = 'square' | 'circle'

/** `radius` is the brush's, in cells. */
export type DrawEditorState = { mode: DrawMode; tool: DrawTool; radius: number }

export type DrawEditorOptions = {
  /** Sends a stroke; false when the table is offline. */
  send: (payload: IntentPayloadMap['map:draw']) => boolean
  /** The middle of the view, where a new brush size is shown when no pointer is. */
  center?: () => Point
  /** The shape to start with. */
  tool?: DrawTool
  /** Something visible changed. */
  onChange: () => void
}

/** A preview nobody answered (lost packet, reconnect) does not stay for ever. */
const PENDING_MS = 5000

/** Brush radius in cells. */
export const RADIUS = { min: 0.25, max: 10, step: 0.25 } as const

/** A press that strays less than this share of the radius is a stamp, not a sweep. */
const STAMP_RADII = 0.1
/** Points closer than this share of the radius add nothing to a path. */
const PATH_STEP_RADII = 0.05
/** A path this long is thinned out, so the preview stays cheap on endless strokes. */
const PATH_COMPACT = 600
const SIZE_PREVIEW_MS = 1200

export class DrawEditor {
  mode: DrawMode = 'carve'
  tool: DrawTool = 'square'
  /** In cells, so it means the same on every map. */
  radius = 1

  private grid: GridSpec = { type: 'square', size: 100, offsetX: 0, offsetY: 0 }
  private canvas = { width: 0, height: 0 }
  private modifiers: DrawModifiers = { free: false, invert: false }
  private stroke: { from: Point; to: Point; path: Point[]; swept: boolean } | null = null
  /** Where to show a freshly chosen brush size. */
  private sizePreview: { at: Point; timer: ReturnType<typeof setTimeout> } | null = null
  private hover: Point | null = null
  private readonly pending = new Map<string, Stroke & { timer: ReturnType<typeof setTimeout> }>()

  constructor(private readonly options: DrawEditorOptions) {
    if (options.tool) this.tool = options.tool
  }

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

  setTool(tool: DrawTool): void {
    if (this.tool === tool) return
    this.stroke = null
    this.tool = tool
    this.options.onChange()
  }

  setRadius(cells: number): void {
    const steps = Math.round(clamp(cells, RADIUS.min, RADIUS.max) / RADIUS.step)
    const radius = steps * RADIUS.step
    if (!Number.isFinite(radius) || radius === this.radius) return
    this.radius = radius
    this.showSize()
    this.options.onChange()
  }

  /** `[` and `]`. */
  stepRadius(direction: 1 | -1): void {
    this.setRadius(this.radius + direction * RADIUS.step)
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
    const at = { x: world.x, y: world.y }
    this.stroke = { from: at, to: at, path: [at], swept: false }
    this.options.onChange()
  }

  move(world: Point): void {
    if (!this.stroke) return
    const at = { x: world.x, y: world.y }
    this.stroke.to = at
    if (this.tool === 'circle') this.extend(this.stroke, at)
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
    if (this.sizePreview) clearTimeout(this.sizePreview.timer)
    this.sizePreview = null
    this.stroke = null
    this.hover = null
  }

  /* -------------------------------- output -------------------------------- */

  get drawing(): boolean {
    return this.stroke !== null
  }

  state(): DrawEditorState {
    return { mode: this.mode, tool: this.tool, radius: this.radius }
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
    else if (!this.stroke) {
      const shape = this.hoverShape()
      if (shape) ghosts.push({ mode: this.effectiveMode(), shape, state: 'hover' })
    }
    return ghosts
  }

  /** Only square grids have cells a rectangle can snap to. */
  private free(): boolean {
    return this.modifiers.free || this.grid.type !== 'square'
  }

  private current(): Stroke | null {
    if (!this.stroke) return null
    if (this.tool === 'circle') {
      const shape = this.brush(this.stroke)
      return this.reaches(shape) ? { mode: this.effectiveMode(), shape } : null
    }
    const { from, to } = this.stroke
    const rect = this.free() ? freeRect(from, to) : cellRect(from, to, this.grid)
    const shape = rect && this.clip(rect)
    return shape ? { mode: this.effectiveMode(), shape } : null
  }

  private hoverShape(): DrawShape | null {
    if (this.tool === 'circle') {
      const at = this.hover ?? this.sizePreview?.at
      return at ? brushShape([at], this.pixels()) : null
    }
    if (!this.hover || this.free()) return null
    return this.clip(cellRect(this.hover, this.hover, this.grid))
  }

  /* --------------------------------- brush --------------------------------- */

  private pixels(): number {
    return this.radius * cellPitch(this.grid)
  }

  private extend(stroke: { from: Point; path: Point[]; swept: boolean }, at: Point): void {
    const radius = this.pixels()
    // A shaky click must not smear the circle; once it is a sweep it stays one.
    if (!stroke.swept && distance(stroke.from, at) < radius * STAMP_RADII) return
    stroke.swept = true
    const last = stroke.path[stroke.path.length - 1]!
    if (distance(last, at) < radius * PATH_STEP_RADII) return
    stroke.path.push(at)
    if (stroke.path.length % PATH_COMPACT === 0) {
      stroke.path = simplifyPath(stroke.path, radius * (PATH_STEP_RADII / 2))
    }
  }

  private brush(stroke: { to: Point; path: Point[]; swept: boolean }): BrushShape {
    // The very end is always part of the stroke, however close to the last point.
    return brushShape(stroke.swept ? [...stroke.path, stroke.to] : stroke.path, this.pixels())
  }

  /** Whether any of the brush could touch the canvas. */
  private reaches(shape: BrushShape): boolean {
    const { width, height } = this.canvas
    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity
    for (const [x, y] of shape.points) {
      minX = Math.min(minX, x)
      minY = Math.min(minY, y)
      maxX = Math.max(maxX, x)
      maxY = Math.max(maxY, y)
    }
    const r = shape.radius
    return maxX + r > 0 && maxY + r > 0 && minX - r < width && minY - r < height
  }

  /** Touch and the slider have no hovering pointer: show the new size mid-view. */
  private showSize(): void {
    if (this.sizePreview) clearTimeout(this.sizePreview.timer)
    this.sizePreview = null
    const at = this.options.center?.()
    if (!at) return
    const timer = setTimeout(() => {
      this.sizePreview = null
      this.options.onChange()
    }, SIZE_PREVIEW_MS)
    this.sizePreview = { at, timer }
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
