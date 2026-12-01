/**
 * Visibility polygons for lights (FR-9). Pure geometry, shared so every client
 * computes the same shadows from the same walls; the browser renders them.
 *
 * The algorithm is the classic angular sweep: collect the endpoints of nearby
 * occluding segments, cast three rays at each (θ−ε, θ, θ+ε), keep the nearest
 * hit per ray, and sort the hits by angle into a fan around the light.
 */

import type { GridSpec } from './grid'
import { HEX_WIDTH } from './grid'
import type { Point, Wall } from './entities'
import { distanceToSegment, wallBlocksLight, wallSegments } from './geometry'

export type Occluder = {
  a: Point
  b: Point
  /** One-way segments only block light arriving from their back side. */
  oneWay: boolean
}

export type SegmentIndex = {
  cell: number
  buckets: Map<string, Occluder[]>
  all: Occluder[]
}

const RAY_EPSILON = 1e-4

/**
 * Uniform-grid bucket index over the walls that block light right now (open
 * doors and windows that let light through are left out).
 */
export function buildSegmentIndex(walls: Iterable<Wall>, cell = 256): SegmentIndex {
  const buckets = new Map<string, Occluder[]>()
  const all: Occluder[] = []
  for (const wall of walls) {
    if (!wallBlocksLight(wall)) continue
    for (const segment of wallSegments(wall)) {
      const occluder: Occluder = { a: segment.a, b: segment.b, oneWay: wall.kind === 'oneWay' }
      all.push(occluder)
      const minX = Math.floor(Math.min(segment.a.x, segment.b.x) / cell)
      const maxX = Math.floor(Math.max(segment.a.x, segment.b.x) / cell)
      const minY = Math.floor(Math.min(segment.a.y, segment.b.y) / cell)
      const maxY = Math.floor(Math.max(segment.a.y, segment.b.y) / cell)
      for (let x = minX; x <= maxX; x++) {
        for (let y = minY; y <= maxY; y++) {
          const key = `${x},${y}`
          const bucket = buckets.get(key)
          if (bucket) bucket.push(occluder)
          else buckets.set(key, [occluder])
        }
      }
    }
  }
  return { cell, buckets, all }
}

/** Occluders whose bucket overlaps the square around `origin`. */
export function queryOccluders(index: SegmentIndex, origin: Point, radius: number): Occluder[] {
  const cell = index.cell
  const minX = Math.floor((origin.x - radius) / cell)
  const maxX = Math.floor((origin.x + radius) / cell)
  const minY = Math.floor((origin.y - radius) / cell)
  const maxY = Math.floor((origin.y + radius) / cell)
  const seen = new Set<Occluder>()
  for (let x = minX; x <= maxX; x++) {
    for (let y = minY; y <= maxY; y++) {
      const bucket = index.buckets.get(`${x},${y}`)
      if (bucket) for (const occluder of bucket) seen.add(occluder)
    }
  }
  return [...seen]
}

/**
 * Whether a one-way segment blocks light from `origin`. Its front is the
 * left-hand side of a→b (with y pointing down, the side the debug overlay's
 * normal ticks point to). Light from the front passes; light from behind is
 * stopped.
 */
export function oneWayBlocks(occluder: Occluder, origin: Point): boolean {
  const dx = occluder.b.x - occluder.a.x
  const dy = occluder.b.y - occluder.a.y
  // Left-hand normal in screen space (y down) is (dy, −dx).
  const side = (origin.x - occluder.a.x) * dy + (origin.y - occluder.a.y) * -dx
  return side <= 0
}

/** Directions are grouped into this many slices; a ray only meets the segments in its own. */
const SECTORS = 360
const TAU = Math.PI * 2
/** A segment this close to the light can be met in any direction, rounding included. */
const NEAR_ORIGIN = 1

const sectorOf = (angle: number): number =>
  Math.min(SECTORS - 1, Math.floor((normalize(angle) / TAU) * SECTORS))

/** Offsets into `flat` by sector: sector s owns `items[starts[s]]` up to `items[starts[s + 1]]`. */
type Sectors = { starts: Int32Array; items: Int32Array }

/**
 * Which sectors each segment spans as seen from `origin`, one sector wider on
 * either side so that a ray grazing its end is never missed. Without this every
 * ray tests every segment, which is quadratic where walls are dense.
 */
function buildSectors(origin: Point, flat: Float64Array): Sectors {
  const count = flat.length / 4
  const first = new Int32Array(count)
  const span = new Int32Array(count)
  const starts = new Int32Array(SECTORS + 1)
  for (let index = 0; index < count; index++) {
    const a = { x: flat[index * 4]!, y: flat[index * 4 + 1]! }
    const b = { x: flat[index * 4 + 2]!, y: flat[index * 4 + 3]! }
    let length = SECTORS
    if (distanceToSegment(origin, a, b) > NEAR_ORIGIN) {
      const start = Math.atan2(a.y - origin.y, a.x - origin.x)
      let sweep = Math.atan2(b.y - origin.y, b.x - origin.x) - start
      // A segment that misses the origin is seen under less than half a turn.
      if (sweep > Math.PI) sweep -= TAU
      else if (sweep < -Math.PI) sweep += TAU
      const low = sectorOf(sweep >= 0 ? start : start + sweep)
      const high = sectorOf(sweep >= 0 ? start + sweep : start)
      first[index] = (low - 1 + SECTORS) % SECTORS
      length = Math.min(SECTORS, ((high - low + SECTORS) % SECTORS) + 3)
    }
    span[index] = length
    for (let step = 0; step < length; step++) {
      starts[((first[index]! + step) % SECTORS) + 1]! += 1
    }
  }
  for (let sector = 0; sector < SECTORS; sector++) starts[sector + 1]! += starts[sector]!
  const items = new Int32Array(starts[SECTORS]!)
  const next = starts.slice(0, SECTORS)
  for (let index = 0; index < count; index++) {
    for (let step = 0; step < span[index]!; step++) {
      const sector = (first[index]! + step) % SECTORS
      items[next[sector]!] = index * 4
      next[sector]! += 1
    }
  }
  return { starts, items }
}

/** Nearest hit of the ray from `origin` at `angle`, against the segments of its sector. */
function castRay(origin: Point, angle: number, flat: Float64Array, sectors: Sectors): Point | null {
  const dx = Math.cos(angle)
  const dy = Math.sin(angle)
  const sector = sectorOf(angle)
  const end = sectors.starts[sector + 1]!
  let bestT = Infinity
  const ox = origin.x
  const oy = origin.y
  for (let item = sectors.starts[sector]!; item < end; item++) {
    const index = sectors.items[item]!
    const ax = flat[index]!
    const ay = flat[index + 1]!
    const sx = flat[index + 2]! - ax
    const sy = flat[index + 3]! - ay
    const denominator = dx * sy - dy * sx
    if (denominator > -1e-12 && denominator < 1e-12) continue
    const qx = ax - ox
    const qy = ay - oy
    const t = (qx * sy - qy * sx) / denominator
    // Hits at the origin are ignored: a light standing exactly on a wall line
    // shines to both sides instead of going dark.
    if (t <= 1e-6 || t >= bestT) continue
    const u = (qx * dy - qy * dx) / denominator
    if (u >= -1e-9 && u <= 1 + 1e-9) bestT = t
  }
  return bestT === Infinity ? null : { x: ox + dx * bestT, y: oy + dy * bestT }
}

/**
 * The region lit by a light at `origin`, clipped to the square of half-side
 * `radius` (the falloff texture fades to nothing at the radius, so the square
 * corners stay dark). Returned as a polygon in angular order around `origin`.
 *
 * Two rays per endpoint (θ±ε) are enough: they land a fraction of a pixel to
 * either side of each corner, which is what the fan needs, and skipping the
 * exact-θ ray saves a third of the work.
 */
export function computeVisibility(
  origin: Point,
  radius: number,
  occluders: readonly Occluder[],
): Point[] {
  const left = origin.x - radius
  const right = origin.x + radius
  const top = origin.y - radius
  const bottom = origin.y + radius
  const corners: Point[] = [
    { x: left, y: top },
    { x: right, y: top },
    { x: right, y: bottom },
    { x: left, y: bottom },
  ]
  const edges: { a: Point; b: Point }[] = [
    { a: corners[0]!, b: corners[1]! },
    { a: corners[1]!, b: corners[2]! },
    { a: corners[2]!, b: corners[3]! },
    { a: corners[3]!, b: corners[0]! },
  ]

  const kept: Occluder[] = []
  for (const occluder of occluders) {
    if (occluder.oneWay && !oneWayBlocks(occluder, origin)) continue
    // Only segments that reach into the light's square can cast a shadow.
    const minX = Math.min(occluder.a.x, occluder.b.x)
    const maxX = Math.max(occluder.a.x, occluder.b.x)
    const minY = Math.min(occluder.a.y, occluder.b.y)
    const maxY = Math.max(occluder.a.y, occluder.b.y)
    if (maxX < left || minX > right || maxY < top || minY > bottom) continue
    kept.push(occluder)
  }

  const flat = new Float64Array((kept.length + 4) * 4)
  let cursor = 0
  for (const segment of [...edges, ...kept]) {
    flat[cursor++] = segment.a.x
    flat[cursor++] = segment.a.y
    flat[cursor++] = segment.b.x
    flat[cursor++] = segment.b.y
  }

  const sectors = buildSectors(origin, flat)

  const targets = new Map<string, Point>()
  const target = (point: Point) => targets.set(`${point.x},${point.y}`, point)
  for (const corner of corners) target(corner)
  for (const segment of kept) {
    for (const point of [segment.a, segment.b]) {
      // Endpoints outside the square do not shape the fan; where the segment
      // crosses the square's edge does, so aim a ray there instead.
      if (point.x >= left && point.x <= right && point.y >= top && point.y <= bottom) {
        target(point)
      }
    }
    for (const edge of edges) {
      const hit = crossing(segment, edge)
      if (hit) target(hit)
    }
  }

  const hits: { angle: number; point: Point }[] = []
  for (const point of targets.values()) {
    const angle = Math.atan2(point.y - origin.y, point.x - origin.x)
    for (const ray of [angle - RAY_EPSILON, angle + RAY_EPSILON]) {
      const hit = castRay(origin, ray, flat, sectors)
      if (hit) hits.push({ angle: normalize(ray), point: hit })
    }
  }
  hits.sort((a, b) => a.angle - b.angle)

  // Drop consecutive duplicates; they add triangles without adding area.
  const polygon: Point[] = []
  for (const hit of hits) {
    const last = polygon[polygon.length - 1]
    if (last && Math.abs(last.x - hit.point.x) < 1e-6 && Math.abs(last.y - hit.point.y) < 1e-6) {
      continue
    }
    polygon.push(hit.point)
  }
  return polygon
}

function crossing(p: { a: Point; b: Point }, q: { a: Point; b: Point }): Point | null {
  const rx = p.b.x - p.a.x
  const ry = p.b.y - p.a.y
  const sx = q.b.x - q.a.x
  const sy = q.b.y - q.a.y
  const denominator = rx * sy - ry * sx
  if (Math.abs(denominator) < 1e-12) return null
  const qx = q.a.x - p.a.x
  const qy = q.a.y - p.a.y
  const t = (qx * sy - qy * sx) / denominator
  const u = (qx * ry - qy * rx) / denominator
  if (t < 0 || t > 1 || u < 0 || u > 1) return null
  return { x: p.a.x + rx * t, y: p.a.y + ry * t }
}

const normalize = (angle: number) => {
  return ((angle % TAU) + TAU) % TAU
}

/** Even-odd point-in-polygon test. */
export function pointInPolygon(point: Point, polygon: readonly Point[]): boolean {
  let inside = false
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i]!
    const b = polygon[j]!
    if (
      a.y > point.y !== b.y > point.y &&
      point.x < ((b.x - a.x) * (point.y - a.y)) / (b.y - a.y) + a.x
    ) {
      inside = !inside
    }
  }
  return inside
}

/* ------------------------------ light sizing ------------------------------ */

/** World pixels per 5 ft cell: the edge for squares, the hex width for hexes. */
export function cellPitch(grid: Pick<GridSpec, 'type' | 'size'>): number {
  return grid.type === 'hex' ? grid.size * HEX_WIDTH : grid.size
}

export const feetToPixels = (feet: number, grid: Pick<GridSpec, 'type' | 'size'>): number =>
  (feet / 5) * cellPitch(grid)

export const pixelsToFeet = (pixels: number, grid: Pick<GridSpec, 'type' | 'size'>): number =>
  Math.round((pixels / cellPitch(grid)) * 5)

/** Players may not give their own token a light larger than this (60 ft, Shadowdark "far"). */
export const PLAYER_LIGHT_MAX_FEET = 60

export type LightPreset = {
  key: string
  label: string
  feet: number
  color: string
  intensity: number
}

/** Shadowdark: torches, lanterns and the Light spell all reach near (30 ft). */
export const LIGHT_PRESETS: LightPreset[] = [
  { key: 'candle', label: 'Candle', feet: 5, color: '#ffcf8a', intensity: 0.8 },
  { key: 'torch', label: 'Torch', feet: 30, color: '#ffb35c', intensity: 1 },
  { key: 'lantern', label: 'Lantern', feet: 30, color: '#ffe0a3', intensity: 1 },
  { key: 'light', label: 'Light spell', feet: 30, color: '#d6e6ff', intensity: 1 },
  { key: 'brazier', label: 'Brazier', feet: 60, color: '#ff9a4a', intensity: 1 },
]
