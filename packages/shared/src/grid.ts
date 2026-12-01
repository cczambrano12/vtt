/**
 * Pure grid/geometry helpers. No DOM, no Pixi, no framework — so they are
 * cheap to unit test and safe to run on both sides of the wire.
 */

import type { GridType, HexOrientation, Point } from './entities'

export type GridSpec = {
  type: GridType
  /** Pixels per cell. */
  size: number
  offsetX: number
  offsetY: number
  /** Hex grids only; pointy-top when absent. */
  orientation?: HexOrientation
}

export const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value))

export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t

export const distance = (a: Point, b: Point): number => Math.hypot(b.x - a.x, b.y - a.y)

/** Shadowdark range bands, in 5 ft cells: close 1, near 6, far 12. */
export type RangeBand = 'close' | 'near' | 'far' | 'out'

export const FEET_PER_CELL = 5

export function feetBetween(a: Point, b: Point, grid: GridSpec): number {
  const cells = distance(a, b) / grid.size
  return Math.round(cells * FEET_PER_CELL)
}

export function rangeBand(a: Point, b: Point, grid: GridSpec): RangeBand {
  const feet = feetBetween(a, b, grid)
  if (feet <= 5) return 'close'
  if (feet <= 30) return 'near'
  if (feet <= 60) return 'far'
  return 'out'
}

export function worldToCell(point: Point, grid: GridSpec): { col: number; row: number } {
  return {
    col: Math.floor((point.x - grid.offsetX) / grid.size),
    row: Math.floor((point.y - grid.offsetY) / grid.size),
  }
}

export function cellToWorld(col: number, row: number, grid: GridSpec): Point {
  return {
    x: grid.offsetX + col * grid.size,
    y: grid.offsetY + row * grid.size,
  }
}

/** Snap to the nearest cell centre. */
export function snapToCellCenter(point: Point, grid: GridSpec): Point {
  const { col, row } = worldToCell(point, grid)
  const base = cellToWorld(col, row, grid)
  return { x: base.x + grid.size / 2, y: base.y + grid.size / 2 }
}

/** Snap to the nearest grid intersection (vertex). */
export function snapToVertex(point: Point, grid: GridSpec): Point {
  const nearestCol = Math.round((point.x - grid.offsetX) / grid.size)
  const nearestRow = Math.round((point.y - grid.offsetY) / grid.size)
  return { x: grid.offsetX + nearestCol * grid.size, y: grid.offsetY + nearestRow * grid.size }
}

/* --------------------------------- hex ---------------------------------- */

/**
 * Pointy-top hexes: a vertex points up. `size` is the circumradius (centre to
 * vertex), so the hex is `sqrt(3)·size` wide and `2·size` tall. Each row is
 * shifted half a hex to the right of the one above.
 *
 * Flat-top hexes (an edge up) are the same layout mirrored across the
 * diagonal: x and y swap, so `sqrt(3)·size` tall, `2·size` wide, and each
 * column sits half a hex below the one to its left. The pitch between
 * neighbouring centres is `sqrt(3)·size` either way.
 */
export const HEX_WIDTH = Math.sqrt(3)

const isFlat = (grid: Pick<GridSpec, 'orientation'>): boolean => grid.orientation === 'flat'

export function hexCenter(col: number, row: number, grid: GridSpec): Point {
  const across = grid.size * HEX_WIDTH * (col + row / 2)
  const down = grid.size * 1.5 * row
  return isFlat(grid)
    ? { x: grid.offsetX + down, y: grid.offsetY + across }
    : { x: grid.offsetX + across, y: grid.offsetY + down }
}

export function worldToHex(point: Point, grid: GridSpec): { col: number; row: number } {
  const dx = (point.x - grid.offsetX) / grid.size
  const dy = (point.y - grid.offsetY) / grid.size
  const [x, y] = isFlat(grid) ? [dy, dx] : [dx, dy]
  const q = (HEX_WIDTH / 3) * x - y / 3
  const r = (2 / 3) * y
  return roundHex(q, r)
}

/** Cube-coordinate rounding, which is exact at hex boundaries. */
function roundHex(q: number, r: number): { col: number; row: number } {
  const x = q
  const z = r
  const y = -x - z
  let rx = Math.round(x)
  let ry = Math.round(y)
  let rz = Math.round(z)
  const dx = Math.abs(rx - x)
  const dy = Math.abs(ry - y)
  const dz = Math.abs(rz - z)

  if (dx > dy && dx > dz) rx = -ry - rz
  else if (dy > dz) ry = -rx - rz
  else rz = -rx - ry

  // `+ 0` turns the -0 that `-ry - rz` can produce into 0.
  return { col: rx + 0, row: rz + 0 }
}

export function nearestHexCenter(point: Point, grid: GridSpec): Point {
  const { col, row } = worldToHex(point, grid)
  return hexCenter(col, row, grid)
}

type Calibration = {
  gridType: string
  hexOrientation?: string
  gridSize: number
  offsetX: number
  offsetY: number
  width: number
  height: number
}

/**
 * Whether a scene edit moves the grid over the map image. Revealed cells are
 * stored as grid coordinates, so they no longer cover the same ground.
 */
export const recalibrated = (before: Calibration, after: Calibration): boolean =>
  before.gridType !== after.gridType ||
  (before.hexOrientation ?? 'pointy') !== (after.hexOrientation ?? 'pointy') ||
  before.gridSize !== after.gridSize ||
  before.offsetX !== after.offsetX ||
  before.offsetY !== after.offsetY ||
  before.width !== after.width ||
  before.height !== after.height

export const hexKey = (col: number, row: number): string => `${col},${row}`

/** Whether `point` lies in one of the revealed hexes (keys from `hexKey`). */
export function inRevealedHex(
  point: Point,
  revealed: ReadonlySet<string>,
  grid: GridSpec,
): boolean {
  if (grid.type !== 'hex' || revealed.size === 0) return false
  const { col, row } = worldToHex(point, grid)
  return revealed.has(hexKey(col, row))
}

/** Corner points of a hex, useful for drawing. Pointy-top starts at the top corner. */
export function hexCorners(
  center: Point,
  size: number,
  orientation: HexOrientation = 'pointy',
): Point[] {
  const start = orientation === 'flat' ? 0 : -Math.PI / 2
  const points: Point[] = []
  for (let i = 0; i < 6; i++) {
    const angle = (Math.PI / 3) * i + start
    points.push({ x: center.x + Math.cos(angle) * size, y: center.y + Math.sin(angle) * size })
  }
  return points
}

export function clampToScene(point: Point, width: number, height: number): Point {
  return { x: clamp(point.x, 0, width), y: clamp(point.y, 0, height) }
}

export function snapPoint(point: Point, grid: GridSpec, mode: 'none' | 'vertex' | 'cell'): Point {
  if (grid.type === 'none' || mode === 'none') return point
  if (grid.type === 'hex') return nearestHexCenter(point, grid)
  return mode === 'vertex' ? snapToVertex(point, grid) : snapToCellCenter(point, grid)
}

/** Token footprint for a token `cells` cells across: a little inside the cell. */
export function tokenSizeForCells(cells: number, gridSize: number): { w: number; h: number } {
  const span = Math.max(gridSize, 8) * cells
  const size = Math.max(16, Math.round(span * 0.9))
  return { w: size, h: size }
}

export function polygonArea(points: readonly Point[]): number {
  let sum = 0
  for (let i = 0; i < points.length; i++) {
    const a = points[i]
    const b = points[(i + 1) % points.length]
    if (!a || !b) continue
    sum += a.x * b.y - b.x * a.y
  }
  return Math.abs(sum) / 2
}

/**
 * Snap target for wall vertices. Square grids snap to half-cell steps (corners,
 * edge midpoints and centres), which covers walls drawn on grid lines and
 * doors in the middle of a cell edge. Hex grids snap to the nearest hex corner
 * or centre.
 */
export function snapWallPoint(point: Point, grid: GridSpec): Point {
  if (grid.type === 'none') return point
  if (grid.type === 'square') {
    const half = grid.size / 2
    return {
      x: grid.offsetX + Math.round((point.x - grid.offsetX) / half) * half,
      y: grid.offsetY + Math.round((point.y - grid.offsetY) / half) * half,
    }
  }
  const center = nearestHexCenter(point, grid)
  let best = center
  let bestDistance = distance(point, center)
  for (const corner of hexCorners(center, grid.size, grid.orientation)) {
    const d = distance(point, corner)
    if (d < bestDistance) {
      best = corner
      bestDistance = d
    }
  }
  return best
}
