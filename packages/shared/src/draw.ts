import { z } from 'zod'
import type { Point } from './entities'
import { distanceToSegment } from './geometry'
import { worldToCell, type GridSpec } from './grid'

/**
 * Map drawing: what a stroke is, and the pointer-side geometry that produces
 * one. The browser only describes strokes; the server turns them into floor
 * (doc 07 §2).
 */

/** Carve removes rock (makes floor); fill puts rock back. */
export const DrawMode = z.enum(['carve', 'fill'])
export type DrawMode = z.infer<typeof DrawMode>

export const MAX_BRUSH_POINTS = 500

/** Far beyond any canvas; keeps integer geometry exact on the server. */
const Coordinate = z.number().min(-200_000).max(200_000)

export const DrawShape = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('rect'),
    x: Coordinate,
    y: Coordinate,
    w: z.number().positive().max(200_000),
    h: z.number().positive().max(200_000),
  }),
  z.object({
    type: z.literal('brush'),
    /** The centre line; a single point stamps one circle. */
    points: z
      .array(z.tuple([Coordinate, Coordinate]))
      .min(1)
      .max(MAX_BRUSH_POINTS),
    radius: z.number().min(1).max(20_000),
  }),
])
export type DrawShape = z.infer<typeof DrawShape>
export type RectShape = Extract<DrawShape, { type: 'rect' }>
export type BrushShape = Extract<DrawShape, { type: 'brush' }>

/** The whole cells from the one under `from` to the one under `to`, inclusive. */
export function cellRect(from: Point, to: Point, grid: GridSpec): RectShape {
  const a = worldToCell(from, grid)
  const b = worldToCell(to, grid)
  const col = Math.min(a.col, b.col)
  const row = Math.min(a.row, b.row)
  // Round the edges, not the size: neighbouring rooms must agree on the edge
  // they share, whatever the cell size.
  const left = round(grid.offsetX + col * grid.size)
  const top = round(grid.offsetY + row * grid.size)
  const right = round(grid.offsetX + (Math.max(a.col, b.col) + 1) * grid.size)
  const bottom = round(grid.offsetY + (Math.max(a.row, b.row) + 1) * grid.size)
  return { type: 'rect', x: left, y: top, w: right - left, h: bottom - top }
}

/** An unsnapped rectangle between two points, or null when it has no area. */
export function freeRect(from: Point, to: Point): RectShape | null {
  const w = Math.abs(from.x - to.x)
  const h = Math.abs(from.y - to.y)
  if (!(w > 0) || !(h > 0)) return null
  return { type: 'rect', x: Math.min(from.x, to.x), y: Math.min(from.y, to.y), w, h }
}

/** How far a polygon may stray from the true circle, in world pixels. */
export const circleTolerance = (radius: number): number =>
  Math.min(2, Math.max(0.5, radius * 0.005))

/** Vertices used to approximate a circle: a multiple of 4, so it keeps its extremes. */
export function circleSegments(radius: number): number {
  const tolerance = Math.min(circleTolerance(radius), radius / 2)
  const exact = Math.PI / Math.acos(1 - tolerance / radius)
  return Math.min(64, Math.max(16, Math.ceil(exact / 4) * 4))
}

/** Douglas–Peucker: drops points closer than `tolerance` to the simplified path. */
export function simplifyPath(points: readonly Point[], tolerance: number): Point[] {
  if (points.length <= 2) return points.slice()
  const keep = new Uint8Array(points.length)
  keep[0] = 1
  keep[points.length - 1] = 1
  const stack: [number, number][] = [[0, points.length - 1]]
  while (stack.length > 0) {
    const [start, end] = stack.pop()!
    let farthest = -1
    let worst = tolerance
    for (let index = start + 1; index < end; index++) {
      const d = distanceToSegment(points[index]!, points[start]!, points[end]!)
      if (d > worst) {
        worst = d
        farthest = index
      }
    }
    if (farthest === -1) continue
    keep[farthest] = 1
    stack.push([start, farthest], [farthest, end])
  }
  return points.filter((_, index) => keep[index] === 1)
}

/** A brush stroke from a raw pointer path, simplified to fit the protocol limit. */
export function brushShape(path: readonly Point[], radius: number): BrushShape {
  let tolerance = radius / 20
  let points = simplifyPath(path, tolerance)
  while (points.length > MAX_BRUSH_POINTS) {
    tolerance *= 1.5
    points = simplifyPath(path, tolerance)
  }
  return {
    type: 'brush',
    points: points.map((point) => [round(point.x), round(point.y)] as [number, number]),
    radius,
  }
}

/* --------------------------------- floor --------------------------------- */

export const FLOOR_MAX_RINGS = 2000
export const FLOOR_MAX_POINTS = 20_000

/** Closed rings (the last point joins the first): floor outlines and holes, nested to any depth. */
export const FloorRings = z
  .array(
    z
      .array(z.tuple([z.number(), z.number()]))
      .min(3)
      .max(FLOOR_MAX_POINTS),
  )
  .max(FLOOR_MAX_RINGS)
  .refine(
    (rings) => rings.reduce((sum, ring) => sum + ring.length, 0) <= FLOOR_MAX_POINTS,
    'Too many points.',
  )

/** A drawn scene's floor. Everything that is not floor is rock. */
export const Drawing = z.object({
  sceneId: z.string(),
  rings: FloorRings,
  canUndo: z.boolean(),
  canRedo: z.boolean(),
  updatedAt: z.number().int(),
})
export type Drawing = z.infer<typeof Drawing>

/**
 * Where the GM erased the darkness of a scene for good: always fully lit,
 * whatever the lights say. Same geometry as a floor, on any kind of map.
 */
export const Fog = z.object({
  sceneId: z.string(),
  rings: FloorRings,
  canUndo: z.boolean(),
  canRedo: z.boolean(),
  updatedAt: z.number().int(),
})
export type Fog = z.infer<typeof Fog>

/** Even-odd over all rings: holes and islands come out right at any depth. */
export function inRings(
  rings: readonly (readonly (readonly [number, number])[])[],
  x: number,
  y: number,
): boolean {
  let inside = false
  for (const ring of rings) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const a = ring[i]!
      const b = ring[j]!
      if (a[1] > y !== b[1] > y && x < ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]) + a[0]) {
        inside = !inside
      }
    }
  }
  return inside
}

const round = (value: number) => Math.round(value * 100) / 100
