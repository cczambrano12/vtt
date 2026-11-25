/**
 * Segment geometry shared by the server (movement blocking) and the browser
 * (wall editing now, visibility polygons in Phase 5). Pure functions, no DOM.
 */

import type { Point, Wall } from './entities'

export type Segment = { a: Point; b: Point }

/** Below this, two directions are treated as parallel. */
const PARALLEL_EPSILON = 1e-9

export type SegmentHit = {
  /** Position along the first segment, 0 at `p1`, 1 at `p2`. */
  t: number
  /** Position along the second segment, 0 at `q1`, 1 at `q2`. */
  u: number
  point: Point
}

/**
 * Intersection of segment p1→p2 with segment q1→q2, endpoints included.
 * Parallel and collinear segments return null: sliding along a wall is not
 * crossing it, and a collinear light ray grazes rather than hits.
 */
export function segmentIntersection(p1: Point, p2: Point, q1: Point, q2: Point): SegmentHit | null {
  const rx = p2.x - p1.x
  const ry = p2.y - p1.y
  const sx = q2.x - q1.x
  const sy = q2.y - q1.y
  const denominator = rx * sy - ry * sx
  if (Math.abs(denominator) < PARALLEL_EPSILON) return null

  const qpx = q1.x - p1.x
  const qpy = q1.y - p1.y
  const t = (qpx * sy - qpy * sx) / denominator
  const u = (qpx * ry - qpy * rx) / denominator
  const eps = 1e-9
  if (t < -eps || t > 1 + eps || u < -eps || u > 1 + eps) return null
  return { t, u, point: { x: p1.x + rx * t, y: p1.y + ry * t } }
}

export function closestPointOnSegment(point: Point, a: Point, b: Point): Point {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const lengthSq = dx * dx + dy * dy
  if (lengthSq === 0) return { x: a.x, y: a.y }
  const t = Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / lengthSq))
  return { x: a.x + dx * t, y: a.y + dy * t }
}

export function distanceToSegment(point: Point, a: Point, b: Point): number {
  const closest = closestPointOnSegment(point, a, b)
  return Math.hypot(point.x - closest.x, point.y - closest.y)
}

type Polyline = Pick<Wall, 'points'>

/** Expands a stored polyline (`[[x, y], …]`) into its segments. */
export function wallSegments(wall: Polyline): Segment[] {
  const segments: Segment[] = []
  for (let index = 1; index < wall.points.length; index++) {
    const from = wall.points[index - 1]
    const to = wall.points[index]
    if (!from || !to) continue
    if (from[0] === to[0] && from[1] === to[1]) continue
    segments.push({ a: { x: from[0], y: from[1] }, b: { x: to[0], y: to[1] } })
  }
  return segments
}

type WallState = Pick<Wall, 'kind' | 'open' | 'blocksLight' | 'blocksMove'>

const opens = (wall: WallState): boolean =>
  (wall.kind === 'door' || wall.kind === 'window') && wall.open

/** Whether this wall stops movement right now (an open door does not). */
export function wallBlocksMovement(wall: WallState): boolean {
  return wall.blocksMove && !opens(wall)
}

/** Whether this wall stops light right now (an open door or window does not). */
export function wallBlocksLight(wall: WallState): boolean {
  return wall.blocksLight && !opens(wall)
}

/** Sensible flags for a freshly drawn wall of each kind. */
export const WALL_DEFAULTS: Record<
  Wall['kind'],
  Pick<Wall, 'blocksLight' | 'blocksMove' | 'open'>
> = {
  wall: { blocksLight: true, blocksMove: true, open: false },
  door: { blocksLight: true, blocksMove: true, open: false },
  // A window lets light through and stops bodies; opening it lets both through.
  window: { blocksLight: false, blocksMove: true, open: false },
  // One-way walls are a light/vision concept; Phase 5 decides which side sees.
  oneWay: { blocksLight: true, blocksMove: false, open: false },
}

/**
 * The first wall that a straight move from `from` to `to` would cross, or null.
 *
 * The start point is excluded (a token standing on a wall line can step away
 * from it), the wall's own endpoints are included (two strokes meeting at a
 * vertex leave no gap to slip through).
 */
export function firstBlockingWall<W extends Polyline & WallState>(
  from: Point,
  to: Point,
  walls: Iterable<W>,
): W | null {
  if (from.x === to.x && from.y === to.y) return null
  let best: { wall: W; t: number } | null = null
  for (const wall of walls) {
    if (!wallBlocksMovement(wall)) continue
    for (const segment of wallSegments(wall)) {
      const hit = segmentIntersection(from, to, segment.a, segment.b)
      if (!hit || hit.t <= 1e-6) continue
      if (!best || hit.t < best.t) best = { wall, t: hit.t }
    }
  }
  return best?.wall ?? null
}

/** Removes the vertex at `index`; returns null if fewer than two points would remain. */
export function removeVertex(
  points: readonly [number, number][],
  index: number,
): [number, number][] | null {
  if (points.length <= 2 || index < 0 || index >= points.length) return null
  return points.filter((_, entry) => entry !== index)
}

/** Inserts `point` after vertex `index` (i.e. on segment index → index + 1). */
export function insertVertex(
  points: readonly [number, number][],
  index: number,
  point: Point,
): [number, number][] {
  const next = points.slice()
  next.splice(index + 1, 0, [point.x, point.y])
  return next
}

/**
 * Splits a polyline at an interior vertex into two polylines sharing that
 * vertex. Returns null when `index` is an endpoint (nothing to split).
 */
export function splitPolyline(
  points: readonly [number, number][],
  index: number,
): [[number, number][], [number, number][]] | null {
  if (index <= 0 || index >= points.length - 1) return null
  return [points.slice(0, index + 1), points.slice(index)]
}
