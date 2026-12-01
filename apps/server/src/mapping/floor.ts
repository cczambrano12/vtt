import { FLOOR_MAX_POINTS, FLOOR_MAX_RINGS, type DrawMode, type DrawShape } from '@vtt/shared'
import {
  differenceRings,
  intersectRings,
  unionRings,
  UNITS_PER_PIXEL,
  type Pair,
  type Ring,
} from './boolean'
import { rectRing, shapeRings } from './shapes'

/**
 * The floor of a drawn map: everything carved out of the rock, as closed rings
 * (outer rings have positive area, holes negative, nested to any depth).
 * Floors are always in canonical form, so equal floors are deeply equal.
 */
export type Floor = Ring[]

export type Canvas = { width: number; height: number; cellSize: number }

/** Floor islands and rock specks smaller than this share of a cell are noise. */
const MIN_RING_CELLS = 0.01
/** A vertex this close (integer units) to the line of its neighbours is rounding. */
const COLLINEAR_UNITS = 1

/** The floor after one stroke, or null when the stroke changes nothing. */
export function applyStroke(
  floor: Floor,
  mode: DrawMode,
  shape: DrawShape,
  canvas: Canvas,
): Floor | null {
  const rings = shapeRings(shape)
  const next =
    mode === 'carve'
      ? unionRings(floor, intersectRings(rings, [canvasRing(canvas)]))
      : differenceRings(floor, rings)
  const result = normalize(next, canvas)
  return sameFloor(floor, result) ? null : result
}

/** The floor that is left when the canvas is resized. */
export function cropFloor(floor: Floor, canvas: Canvas): Floor {
  return normalize(intersectRings(floor, [canvasRing(canvas)]), canvas)
}

export function floorFits(floor: Floor): boolean {
  return floor.length <= FLOOR_MAX_RINGS && pointCount(floor) <= FLOOR_MAX_POINTS
}

export const pointCount = (floor: Floor): number =>
  floor.reduce((sum, ring) => sum + ring.length, 0)

/** Even-odd over all rings: holes and islands come out right at any depth. */
export function onFloor(floor: Floor, x: number, y: number): boolean {
  let inside = false
  for (const ring of floor) {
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

/** Signed area: positive for floor outlines, negative for holes. */
export function ringArea(ring: readonly Pair[]): number {
  // Relative to the first point, to keep the products small and precise.
  const origin = ring[0]
  if (!origin) return 0
  let sum = 0
  for (let index = 1; index + 1 < ring.length; index++) {
    const a = ring[index]!
    const b = ring[index + 1]!
    sum += (a[0] - origin[0]) * (b[1] - origin[1]) - (b[0] - origin[0]) * (a[1] - origin[1])
  }
  return sum / 2
}

export const sameFloor = (a: Floor, b: Floor): boolean =>
  a.length === b.length &&
  a.every((ring, index) => {
    const other = b[index]!
    return (
      ring.length === other.length &&
      ring.every((point, at) => point[0] === other[at]![0] && point[1] === other[at]![1])
    )
  })

const canvasRing = (canvas: Canvas): Ring => rectRing(0, 0, canvas.width, canvas.height)

function normalize(rings: Ring[], canvas: Canvas): Floor {
  const smallest = canvas.cellSize * canvas.cellSize * MIN_RING_CELLS
  const kept: Ring[] = []
  for (const ring of rings) {
    const clean = dropCollinear(ring)
    if (clean.length < 3 || Math.abs(ringArea(clean)) < smallest) continue
    kept.push(startAtSmallest(clean))
  }
  return kept.sort(compareRings)
}

/**
 * Removes vertices that do not bend the outline, including the sub-pixel kinks
 * integer rounding leaves where a cut was made and later undone. One unit is a
 * hundredth of a pixel, so real corners are never touched.
 */
function dropCollinear(ring: Ring): Ring {
  const points = ring.slice()
  let index = 0
  let stable = 0
  while (points.length >= 3 && stable < points.length) {
    index %= points.length
    const previous = points[(index + points.length - 1) % points.length]!
    const point = points[index]!
    const next = points[(index + 1) % points.length]!
    if (isStraight(previous, point, next)) {
      points.splice(index, 1)
      // Both neighbours have a new neighbour; look at the previous one again.
      index = (index + points.length - 1) % Math.max(1, points.length)
      stable = 0
    } else {
      index += 1
      stable += 1
    }
  }
  return points
}

function isStraight(a: Pair, b: Pair, c: Pair): boolean {
  const ux = c[0] - a[0]
  const uy = c[1] - a[1]
  const length = Math.hypot(ux, uy)
  // There and back again: a spike with no width.
  if (length === 0) return true
  const offset = Math.abs(ux * (b[1] - a[1]) - uy * (b[0] - a[0])) / length
  return offset * UNITS_PER_PIXEL <= COLLINEAR_UNITS + 1e-6
}

const comparePoints = (a: Pair, b: Pair) => a[0] - b[0] || a[1] - b[1]

function startAtSmallest(ring: Ring): Ring {
  let smallest = 0
  for (let index = 1; index < ring.length; index++) {
    if (compareAt(ring, index, smallest) < 0) smallest = index
  }
  return [...ring.slice(smallest), ...ring.slice(0, smallest)]
}

/** Compares two starting points of one ring; a self-touching ring can repeat a vertex. */
function compareAt(ring: Ring, a: number, b: number): number {
  for (let step = 0; step < ring.length; step++) {
    const order = comparePoints(ring[(a + step) % ring.length]!, ring[(b + step) % ring.length]!)
    if (order !== 0) return order
  }
  return 0
}

function compareRings(a: Ring, b: Ring): number {
  for (let index = 0; index < Math.min(a.length, b.length); index++) {
    const order = comparePoints(a[index]!, b[index]!)
    if (order !== 0) return order
  }
  return a.length - b.length
}
