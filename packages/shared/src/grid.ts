/**
 * Pure grid/geometry helpers. No DOM, no Pixi, no framework — so they are
 * cheap to unit test and safe to run on both sides of the wire.
 */

import type { GridType, Point } from './entities'

export type GridSpec = {
  type: GridType
  /** Pixels per cell. */
  size: number
  offsetX: number
  offsetY: number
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

export function clampToScene(point: Point, width: number, height: number): Point {
  return { x: clamp(point.x, 0, width), y: clamp(point.y, 0, height) }
}

export function snapPoint(point: Point, grid: GridSpec, mode: 'none' | 'vertex' | 'cell'): Point {
  if (grid.type === 'none' || mode === 'none') return point
  return mode === 'vertex' ? snapToVertex(point, grid) : snapToCellCenter(point, grid)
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
