import {
  closestPointOnSegment,
  distance,
  distanceToSegment,
  insertVertex,
  newId,
  removeVertex,
  snapWallPoint,
  splitPolyline,
  WALL_DEFAULTS,
  type GridSpec,
  type Point,
  type Wall,
  type WallCreate,
} from '@vtt/shared'

/**
 * The GM's wall editor, without any rendering. The stage feeds it world
 * coordinates and the current zoom; it keeps the draft polyline, the selected
 * stroke, vertex drags and an undo/redo history, and emits batches of wall
 * changes. Keeping Pixi out of it is what makes it unit-testable.
 */

export type WallKind = Wall['kind']

export type WallBatch = { put: Wall[]; del: string[] }

export type WallStyle = Pick<Wall, 'kind' | 'blocksLight' | 'blocksMove' | 'secret'>

export type WallHit =
  | { type: 'vertex'; wallId: string; index: number; point: Point }
  | { type: 'insert'; wallId: string; index: number; point: Point }
  | { type: 'segment'; wallId: string; index: number; point: Point }

export type WallEditorState = {
  style: WallStyle
  draftPoints: number
  selected: Wall | null
  canUndo: boolean
  canRedo: boolean
}

type HistoryEntry = { redo: WallBatch; undo: WallBatch }

export type WallEditorOptions = {
  sceneId: () => string
  commit: (batch: { put: WallCreate[]; del: string[] }) => void
  onChange: () => void
}

/** Screen pixels within which a point snaps to an existing wall vertex. */
export const VERTEX_SNAP_PX = 12
/** Screen pixels within which a point snaps onto a drawn map's outline. */
export const OUTLINE_SNAP_PX = 16
/** World pixels a grid point may be off the outline and still count as on it. */
const ON_OUTLINE = 0.5
/** Screen pixels for grabbing a vertex or segment; larger on touch screens. */
export const HANDLE_PX = 12
const HISTORY_LIMIT = 200

const toCreate = (wall: Wall): WallCreate => ({
  id: wall.id,
  points: wall.points,
  kind: wall.kind,
  open: wall.open,
  blocksLight: wall.blocksLight,
  blocksMove: wall.blocksMove,
  secret: wall.secret,
})

const asPoint = (pair: [number, number]): Point => ({ x: pair[0], y: pair[1] })

export class WallEditor {
  /** Server walls overlaid with this editor's optimistic changes. */
  walls = new Map<string, Wall>()
  style: WallStyle = { kind: 'wall', ...pick(WALL_DEFAULTS.wall), secret: false }
  draft: Point[] | null = null
  /** Snapped cursor, for the rubber band and the snap marker. */
  hover: Point | null = null
  selectedId: string | null = null
  /** Bigger handles on coarse pointers (touch). */
  handleScale = 1
  /** Bumped on every change to `walls`, so renderers can cache by it. */
  revision = 0

  private grid: GridSpec = { type: 'none', size: 100, offsetX: 0, offsetY: 0 }
  /** A drawn map's floor outline (closed rings); empty on image maps. */
  private outline: readonly (readonly [number, number][])[] = []
  private vertexDrag: { wallId: string; index: number; before: Wall } | null = null
  private undoStack: HistoryEntry[] = []
  private redoStack: HistoryEntry[] = []

  constructor(private readonly options: WallEditorOptions) {}

  /* -------------------------------- inputs -------------------------------- */

  setWalls(walls: Iterable<Wall>): void {
    const next = new Map<string, Wall>()
    for (const wall of walls) next.set(wall.id, wall)
    // Keep the dragged vertex under the pointer while patches arrive.
    const drag = this.vertexDrag
    if (drag) {
      const local = this.walls.get(drag.wallId)
      if (local && next.has(drag.wallId)) next.set(drag.wallId, local)
    }
    this.walls = next
    this.revision += 1
    if (this.selectedId && !next.has(this.selectedId)) this.selectedId = null
    this.options.onChange()
  }

  setGrid(grid: GridSpec): void {
    this.grid = grid
  }

  /**
   * The floor of a drawn map. Points snap to it rather than to the walls made
   * from it: those have gaps where doors are, and a door must be able to move
   * along the wall it opens.
   */
  setOutline(rings: readonly (readonly [number, number][])[]): void {
    this.outline = rings
  }

  setStyle(style: Partial<WallStyle>): void {
    const kindChanged = style.kind !== undefined && style.kind !== this.style.kind
    this.style = {
      ...this.style,
      ...(kindChanged && style.kind ? pick(WALL_DEFAULTS[style.kind]) : {}),
      ...style,
    }
    if (this.style.kind !== 'door') this.style.secret = false
    // Restyling while a stroke is selected restyles that stroke.
    const selected = this.selected()
    if (selected) {
      const flags = kindChanged && style.kind ? pick(WALL_DEFAULTS[style.kind]) : {}
      const next: Wall = { ...selected, ...flags, ...style }
      if (next.kind !== 'door' && next.kind !== 'window') next.open = false
      if (next.kind !== 'door') next.secret = false
      this.record({ put: [next], del: [] }, { put: [selected], del: [] })
    }
    this.options.onChange()
  }

  state(): WallEditorState {
    return {
      style: { ...this.style },
      draftPoints: this.draft?.length ?? 0,
      selected: this.selected(),
      canUndo: this.undoStack.length > 0,
      canRedo: this.redoStack.length > 0,
    }
  }

  selected(): Wall | null {
    return this.selectedId ? (this.walls.get(this.selectedId) ?? null) : null
  }

  /* -------------------------------- snapping ------------------------------- */

  /**
   * Snaps a world point: to an existing vertex within a few screen pixels
   * first (so strokes join exactly), then to a drawn map's outline, then to the
   * grid. `free` skips all three.
   */
  snap(
    world: Point,
    scale: number,
    free = false,
    ignore?: { wallId: string; index: number },
  ): Point {
    if (free) return world
    const radius = (VERTEX_SNAP_PX * this.handleScale) / scale
    let best: Point | null = null
    let bestDistance = radius
    const consider = (point: Point) => {
      const d = distance(world, point)
      if (d <= bestDistance) {
        best = point
        bestDistance = d
      }
    }
    for (const wall of this.walls.values()) {
      wall.points.forEach((pair, index) => {
        if (ignore && ignore.wallId === wall.id && ignore.index === index) return
        consider(asPoint(pair))
      })
    }
    // Close a room by snapping back to the draft's first point.
    const first = this.draft?.[0]
    if (first && (this.draft?.length ?? 0) >= 2) consider(first)
    return best ?? this.snapOutline(world, scale) ?? snapWallPoint(world, this.grid)
  }

  /**
   * A point on the outline near `world`. Along a straight wall it prefers grid
   * points, so doors line up with the cells; only on the same segment, or a
   * curve would jump to wherever it happens to cross the grid.
   */
  private snapOutline(world: Point, scale: number): Point | null {
    let bestDistance = (OUTLINE_SNAP_PX * this.handleScale) / scale
    let best: { point: Point; a: Point; b: Point } | null = null
    for (const ring of this.outline) {
      for (let index = 0; index < ring.length; index++) {
        const from = ring[index]!
        const to = ring[(index + 1) % ring.length]!
        const a = { x: from[0], y: from[1] }
        const b = { x: to[0], y: to[1] }
        const point = closestPointOnSegment(world, a, b)
        const d = distance(world, point)
        if (d > bestDistance) continue
        bestDistance = d
        best = { point, a, b }
      }
    }
    if (!best) return null
    const onGrid = snapWallPoint(world, this.grid)
    if (this.grid.type !== 'none' && distanceToSegment(onGrid, best.a, best.b) <= ON_OUTLINE) {
      return onGrid
    }
    return { x: round(best.point.x), y: round(best.point.y) }
  }

  setHover(world: Point | null, scale: number, free = false): void {
    this.hover = world ? this.snap(world, scale, free) : null
    this.options.onChange()
  }

  /* ------------------------------- hit testing ----------------------------- */

  /**
   * What is under the pointer. The selected stroke's vertex and insert handles
   * win, then any segment. Coordinates are world; radii are screen pixels.
   * Walls of a drawing cannot be hit: they change when the drawing does.
   */
  hitTest(world: Point, scale: number): WallHit | null {
    const radius = (HANDLE_PX * this.handleScale) / scale
    const selected = this.selected()
    if (selected) {
      for (let index = 0; index < selected.points.length; index++) {
        const point = asPoint(selected.points[index]!)
        if (distance(world, point) <= radius) {
          return { type: 'vertex', wallId: selected.id, index, point }
        }
      }
      for (let index = 1; index < selected.points.length; index++) {
        const a = asPoint(selected.points[index - 1]!)
        const b = asPoint(selected.points[index]!)
        const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
        if (distance(world, mid) <= radius) {
          return { type: 'insert', wallId: selected.id, index: index - 1, point: mid }
        }
      }
    }

    let best: WallHit | null = null
    let bestDistance = radius
    for (const wall of this.walls.values()) {
      if (wall.source === 'drawing') continue
      for (let index = 1; index < wall.points.length; index++) {
        const a = asPoint(wall.points[index - 1]!)
        const b = asPoint(wall.points[index]!)
        const point = closestPointOnSegment(world, a, b)
        const d = distance(world, point)
        if (d <= bestDistance) {
          bestDistance = d
          best = { type: 'segment', wallId: wall.id, index: index - 1, point }
        }
      }
    }
    return best
  }

  /* --------------------------------- drafting ------------------------------ */

  /**
   * A tap in the wall tool. While drafting it adds a point (closing the room
   * when it lands on the first point). Otherwise it selects the stroke under
   * the pointer, inserts a vertex on a selected stroke's midpoint handle,
   * clears the selection, or starts a new draft.
   */
  tap(world: Point, scale: number, free = false, branch = false): void {
    // Shift: a new stroke from here, even on an existing node or stroke
    // (the snap puts its first point exactly on the node).
    if (branch && !this.draft) {
      this.startDraft(this.snap(world, scale, free))
      return
    }
    if (this.draft) {
      const point = this.snap(world, scale, free)
      const last = this.draft[this.draft.length - 1]
      const first = this.draft[0]
      if (last && distance(last, point) < 0.5) return
      if (first && this.draft.length >= 3 && distance(first, point) < 0.5) {
        this.draft.push({ ...first })
        this.finish()
        return
      }
      this.draft.push(point)
      this.options.onChange()
      return
    }

    const hit = this.hitTest(world, scale)
    if (hit?.type === 'insert') {
      this.insertVertex(hit.wallId, hit.index, this.snap(world, scale, free))
      return
    }
    if (hit) {
      this.selectedId = hit.wallId
      this.options.onChange()
      return
    }
    if (this.selectedId) {
      this.selectedId = null
      this.options.onChange()
      return
    }
    this.draft = [this.snap(world, scale, free)]
    this.options.onChange()
  }

  /** Begins a new stroke at `point` (a node's exact position, for branching). */
  startDraft(point: Point): void {
    this.selectedId = null
    this.draft = [{ x: point.x, y: point.y }]
    this.options.onChange()
  }

  /** Commits the draft as one stroke (needs two distinct points). */
  finish(): boolean {
    const draft = this.draft
    this.draft = null
    if (!draft || draft.length < 2) {
      this.options.onChange()
      return false
    }
    const wall: Wall = {
      id: newId('wal'),
      sceneId: this.options.sceneId(),
      points: draft.map((point) => [round(point.x), round(point.y)] as [number, number]),
      kind: this.style.kind,
      open: false,
      blocksLight: this.style.blocksLight,
      blocksMove: this.style.blocksMove,
      secret: this.style.secret,
      source: 'manual',
      createdAt: Date.now(),
    }
    this.record({ put: [wall], del: [] }, { put: [], del: [wall.id] })
    return true
  }

  removeLastPoint(): void {
    if (!this.draft) return
    this.draft.pop()
    if (this.draft.length === 0) this.draft = null
    this.options.onChange()
  }

  /** Esc: drop the draft, then the selection. Returns false when idle. */
  cancel(): boolean {
    if (this.draft) {
      this.draft = null
      this.options.onChange()
      return true
    }
    if (this.selectedId) {
      this.selectedId = null
      this.options.onChange()
      return true
    }
    return false
  }

  /* ------------------------------- vertex drag ----------------------------- */

  beginVertexDrag(wallId: string, index: number): boolean {
    const wall = this.walls.get(wallId)
    if (!wall || index < 0 || index >= wall.points.length) return false
    this.vertexDrag = { wallId, index, before: wall }
    return true
  }

  dragVertexTo(world: Point, scale: number, free = false): void {
    const drag = this.vertexDrag
    if (!drag) return
    const wall = this.walls.get(drag.wallId)
    if (!wall) return
    const point = this.snap(world, scale, free, { wallId: drag.wallId, index: drag.index })
    const points = wall.points.slice()
    points[drag.index] = [round(point.x), round(point.y)]
    this.walls.set(wall.id, { ...wall, points })
    this.revision += 1
    this.hover = point
    this.options.onChange()
  }

  endVertexDrag(): void {
    const drag = this.vertexDrag
    this.vertexDrag = null
    if (!drag) return
    const after = this.walls.get(drag.wallId)
    if (!after) return
    const moved = after.points[drag.index]
    const original = drag.before.points[drag.index]
    if (moved && original && moved[0] === original[0] && moved[1] === original[1]) return
    this.record({ put: [after], del: [] }, { put: [drag.before], del: [] })
  }

  cancelVertexDrag(): void {
    const drag = this.vertexDrag
    this.vertexDrag = null
    if (!drag) return
    this.walls.set(drag.wallId, drag.before)
    this.revision += 1
    this.options.onChange()
  }

  get draggingVertex(): boolean {
    return this.vertexDrag !== null
  }

  /* --------------------------------- edits --------------------------------- */

  insertVertex(wallId: string, segmentIndex: number, point: Point): void {
    const wall = this.walls.get(wallId)
    if (!wall) return
    const next: Wall = {
      ...wall,
      points: insertVertex(wall.points, segmentIndex, { x: round(point.x), y: round(point.y) }),
    }
    this.selectedId = wallId
    this.record({ put: [next], del: [] }, { put: [wall], del: [] })
  }

  removeVertex(wallId: string, index: number): boolean {
    const wall = this.walls.get(wallId)
    if (!wall) return false
    const points = removeVertex(wall.points, index)
    if (!points) return false
    this.record({ put: [{ ...wall, points }], del: [] }, { put: [wall], del: [] })
    return true
  }

  /** Breaks a stroke in two at an interior vertex. */
  splitAt(wallId: string, index: number): boolean {
    const wall = this.walls.get(wallId)
    if (!wall) return false
    const halves = splitPolyline(wall.points, index)
    if (!halves) return false
    const now = Date.now()
    const first: Wall = { ...wall, id: newId('wal'), points: halves[0], createdAt: now }
    const second: Wall = { ...wall, id: newId('wal'), points: halves[1], createdAt: now }
    this.selectedId = first.id
    this.record(
      { put: [first, second], del: [wall.id] },
      { put: [wall], del: [first.id, second.id] },
    )
    return true
  }

  /**
   * Removes one segment (between vertex `segmentIndex` and the next) and
   * keeps the rest. An open stroke falls into up to two pieces; a closed room
   * reopens as one stroke. Pieces shorter than a segment are dropped.
   */
  deleteSegment(wallId: string, segmentIndex: number): boolean {
    const wall = this.walls.get(wallId)
    if (!wall) return false
    const points = wall.points
    if (segmentIndex < 0 || segmentIndex >= points.length - 1) return false
    if (points.length <= 2) {
      this.deleteWall(wallId)
      return true
    }

    const head = points.slice(0, segmentIndex + 1)
    const tail = points.slice(segmentIndex + 1)
    const first = points[0]!
    const last = points[points.length - 1]!
    const closed = first[0] === last[0] && first[1] === last[1]
    // A closed loop has no ends: removing a segment leaves one open stroke
    // that runs from the far side of the gap round to its near side.
    const pieces = closed ? [[...tail, ...head.slice(1)]] : [head, tail]
    const kept = pieces.filter((piece) => piece.length >= 2)

    if (kept.length === 0) {
      this.deleteWall(wallId)
      return true
    }
    const now = Date.now()
    const put: Wall[] = kept.map((piece, index) =>
      index === 0
        ? { ...wall, points: piece }
        : { ...wall, id: newId('wal'), points: piece, createdAt: now },
    )
    this.selectedId = wall.id
    this.record({ put, del: [] }, { put: [wall], del: put.slice(1).map((piece) => piece.id) })
    return true
  }

  deleteWall(wallId: string): void {
    const wall = this.walls.get(wallId)
    if (!wall) return
    if (this.selectedId === wallId) this.selectedId = null
    this.record({ put: [], del: [wall.id] }, { put: [wall], del: [] })
  }

  deleteSelected(): boolean {
    if (!this.selectedId) return false
    this.deleteWall(this.selectedId)
    return true
  }

  /* -------------------------------- history -------------------------------- */

  undo(): boolean {
    const entry = this.undoStack.pop()
    if (!entry) return false
    this.redoStack.push(entry)
    this.apply(entry.undo)
    return true
  }

  redo(): boolean {
    const entry = this.redoStack.pop()
    if (!entry) return false
    this.undoStack.push(entry)
    this.apply(entry.redo)
    return true
  }

  /** A new scene has its own walls; the history would point at nothing. */
  resetHistory(): void {
    this.undoStack = []
    this.redoStack = []
    this.draft = null
    this.selectedId = null
    this.vertexDrag = null
    this.options.onChange()
  }

  private record(redo: WallBatch, undo: WallBatch): void {
    this.undoStack.push({ redo, undo })
    if (this.undoStack.length > HISTORY_LIMIT) this.undoStack.shift()
    this.redoStack = []
    this.apply(redo)
  }

  /** Applies a batch optimistically and sends it; the server echo replaces it. */
  private apply(batch: WallBatch): void {
    for (const id of batch.del) this.walls.delete(id)
    for (const wall of batch.put) this.walls.set(wall.id, wall)
    this.revision += 1
    if (this.selectedId && !this.walls.has(this.selectedId)) this.selectedId = null
    this.options.commit({ put: batch.put.map(toCreate), del: batch.del })
    this.options.onChange()
  }
}

function pick(flags: Pick<Wall, 'blocksLight' | 'blocksMove' | 'open'>) {
  return { blocksLight: flags.blocksLight, blocksMove: flags.blocksMove }
}

/** Two decimals is far below a pixel and keeps stored geometry tidy. */
const round = (value: number) => Math.round(value * 100) / 100
