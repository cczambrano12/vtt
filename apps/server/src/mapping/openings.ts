import type { Wall } from '@vtt/shared'
import type { Pair, Ring } from './boolean'

/**
 * Doors, windows and one-way walls drawn on a contour replace that stretch of
 * wall. Without this, opening a door would reveal the wall behind it.
 */

export type Opening = { a: Pair; b: Pair }

/** A gap in a ring, as distances along it. `end` may pass the ring's length (wraps). */
type Gap = { start: number; end: number; from: Pair; to: Pair }

/** How much longer than the door the stretch of wall it replaces may be. */
const MAX_ARC_RATIO = 1.5

/** The strokes that cut the contour: the GM's own doors, windows and one-way walls. */
export function openingsOf(walls: Iterable<Pick<Wall, 'kind' | 'points'>>): Opening[] {
  const openings: Opening[] = []
  for (const wall of walls) {
    if (wall.kind === 'wall') continue
    const a = wall.points[0]
    const b = wall.points[wall.points.length - 1]
    if (a && b) openings.push({ a, b })
  }
  return openings
}

/**
 * The polylines left of a ring after its openings are cut out: the closed ring
 * itself when nothing cuts it, possibly none when everything does.
 */
export function cutRing(ring: Ring, openings: readonly Opening[], tolerance: number): Pair[][] {
  const closed = [...ring, ring[0]!]
  if (openings.length === 0) return [closed]

  const marks = [0]
  for (let index = 1; index < closed.length; index++) {
    marks.push(marks[index - 1]! + gapBetween(closed[index - 1]!, closed[index]!))
  }
  const length = marks[marks.length - 1]!
  const bounds = boundsOf(ring, tolerance)

  const gaps: Gap[] = []
  for (const opening of openings) {
    if (!within(opening.a, bounds) || !within(opening.b, bounds)) continue
    const gap = gapFor(closed, marks, length, opening, tolerance)
    if (gap) gaps.push(gap)
  }
  if (gaps.length === 0) return [closed]

  const merged = mergeGaps(gaps, length)
  if (merged === 'everything') return []
  return merged
    .map((gap, index) => {
      const next = merged[(index + 1) % merged.length]!
      const end = index + 1 < merged.length ? next.start : next.start + length
      return stretch(closed, marks, length, gap.end, end, gap.to, next.from)
    })
    .filter((line) => line.length >= 2)
}

function gapFor(
  closed: Pair[],
  marks: number[],
  length: number,
  opening: Opening,
  tolerance: number,
): Gap | null {
  const a = project(closed, marks, opening.a)
  const b = project(closed, marks, opening.b)
  if (a.distance > tolerance || b.distance > tolerance) return null
  const chord = gapBetween(a.point, b.point)
  if (chord < 0.01) return null

  const forward = (b.at - a.at + length) % length
  const backward = length - forward
  if (Math.min(forward, backward) > chord * MAX_ARC_RATIO) return null
  return forward <= backward
    ? { start: a.at, end: a.at + forward, from: opening.a, to: opening.b }
    : { start: b.at, end: b.at + backward, from: opening.b, to: opening.a }
}

/** Gaps sorted along the ring, overlapping ones joined; starts within [0, length). */
function mergeGaps(gaps: Gap[], length: number): Gap[] | 'everything' {
  const sorted = gaps
    .map((gap) => {
      const start = gap.start % length
      return { ...gap, start, end: start + (gap.end - gap.start) }
    })
    .sort((p, q) => p.start - q.start)

  const merged: Gap[] = []
  for (const gap of sorted) {
    const last = merged[merged.length - 1]
    if (!last || gap.start > last.end) merged.push(gap)
    else if (gap.end > last.end) merged[merged.length - 1] = { ...last, end: gap.end, to: gap.to }
  }

  // The last gap may wrap over the first ones.
  while (merged.length > 1) {
    const first = merged[0]!
    const last = merged[merged.length - 1]!
    if (last.end < first.start + length) break
    merged.shift()
    if (first.end + length > last.end) {
      merged[merged.length - 1] = { ...last, end: first.end + length, to: first.to }
    }
  }
  const only = merged[0]!
  return merged.length === 1 && only.end - only.start >= length ? 'everything' : merged
}

/**
 * The outline between two positions, with the openings' real endpoints added
 * at its ends: a door drawn a pixel off the wall must not leave a crack.
 */
function stretch(
  closed: Pair[],
  marks: number[],
  length: number,
  start: number,
  end: number,
  before: Pair,
  after: Pair,
): Pair[] {
  const line: Pair[] = [before, pointAt(closed, marks, start % length)]
  const count = closed.length - 1
  // Two laps cover a stretch that starts late and wraps around.
  for (let index = 0; index <= count * 2; index++) {
    const at = marks[index % count]! + Math.floor(index / count) * length
    if (at > start && at < end) line.push(closed[index % count]!)
  }
  line.push(pointAt(closed, marks, end % length), after)
  return line.filter((point, index) => {
    const previous = line[index - 1]
    return !previous || previous[0] !== point[0] || previous[1] !== point[1]
  })
}

function project(closed: Pair[], marks: number[], target: Pair) {
  let best = { at: 0, point: closed[0]!, distance: Infinity }
  for (let index = 1; index < closed.length; index++) {
    const a = closed[index - 1]!
    const b = closed[index]!
    const dx = b[0] - a[0]
    const dy = b[1] - a[1]
    const lengthSq = dx * dx + dy * dy
    const t =
      lengthSq === 0
        ? 0
        : Math.max(0, Math.min(1, ((target[0] - a[0]) * dx + (target[1] - a[1]) * dy) / lengthSq))
    const point: Pair = [a[0] + dx * t, a[1] + dy * t]
    const distance = gapBetween(point, target)
    if (distance < best.distance) {
      best = { at: marks[index - 1]! + Math.sqrt(lengthSq) * t, point, distance }
    }
  }
  return best
}

function pointAt(closed: Pair[], marks: number[], at: number): Pair {
  for (let index = 1; index < closed.length; index++) {
    if (at > marks[index]! && index < closed.length - 1) continue
    const a = closed[index - 1]!
    const b = closed[index]!
    const span = marks[index]! - marks[index - 1]!
    const t = span === 0 ? 0 : Math.max(0, Math.min(1, (at - marks[index - 1]!) / span))
    return [round(a[0] + (b[0] - a[0]) * t), round(a[1] + (b[1] - a[1]) * t)]
  }
  return closed[0]!
}

const gapBetween = (a: Pair, b: Pair) => Math.hypot(a[0] - b[0], a[1] - b[1])
const round = (value: number) => Math.round(value * 100) / 100

function boundsOf(ring: Ring, margin: number) {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const [x, y] of ring) {
    minX = Math.min(minX, x)
    minY = Math.min(minY, y)
    maxX = Math.max(maxX, x)
    maxY = Math.max(maxY, y)
  }
  return { minX: minX - margin, minY: minY - margin, maxX: maxX + margin, maxY: maxY + margin }
}

const within = (point: Pair, box: ReturnType<typeof boundsOf>) =>
  point[0] >= box.minX && point[0] <= box.maxX && point[1] >= box.minY && point[1] <= box.maxY
