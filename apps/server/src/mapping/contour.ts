import type { Pair } from './boolean'
import type { Floor } from './floor'
import { cutRing, type Opening } from './openings'

/** How far (in cells) a door's end may be from the wall it is set in. */
const OPENING_TOLERANCE_CELLS = 0.05

/**
 * The walls of a floor, as polylines: every ring (closed, first point repeated
 * at the end) minus the openings cut into it.
 */
export function contourLines(
  floor: Floor,
  openings: readonly Opening[],
  cellSize: number,
): Pair[][] {
  return floor.flatMap((ring) => cutRing(ring, openings, cellSize * OPENING_TOLERANCE_CELLS))
}
