import { booleanOp, ClipType, EndType, FillRule, inflatePaths, JoinType } from 'clipper2-ts'

/**
 * The only file that knows the polygon library. Booleans run on integers
 * (hundredths of a world pixel), which is what keeps the coincident, collinear
 * edges of grid-snapped rooms exact.
 */

export type Pair = [number, number]
/** A closed ring (implicitly: the last point joins the first), in world pixels. */
export type Ring = Pair[]

export const UNITS_PER_PIXEL = 100

type IntPath = { x: number; y: number }[]

const toUnits = (value: number) => Math.round(value * UNITS_PER_PIXEL)
const toPixels = (value: number) => value / UNITS_PER_PIXEL

const toPath = (ring: readonly Pair[]): IntPath =>
  ring.map(([x, y]) => ({ x: toUnits(x), y: toUnits(y) }))
// `+ 0` turns -0 into 0, so equal rings also serialise equally.
const fromPath = (path: IntPath): Ring =>
  path.map((point): Pair => [toPixels(point.x) + 0, toPixels(point.y) + 0])

function run(type: ClipType, subject: readonly Ring[], clip: readonly Ring[]): Ring[] {
  return booleanOp(type, subject.map(toPath), clip.map(toPath), FillRule.NonZero).map(fromPath)
}

export const unionRings = (a: readonly Ring[], b: readonly Ring[]) => run(ClipType.Union, a, b)
export const differenceRings = (a: readonly Ring[], b: readonly Ring[]) =>
  run(ClipType.Difference, a, b)
export const intersectRings = (a: readonly Ring[], b: readonly Ring[]) =>
  run(ClipType.Intersection, a, b)

/** The area swept by a circle of `radius` moving along `path`. */
export function sweepCircle(path: readonly Pair[], radius: number, tolerance: number): Ring[] {
  return inflatePaths(
    [toPath(path)],
    toUnits(radius),
    JoinType.Round,
    EndType.Round,
    2,
    toUnits(tolerance),
  ).map(fromPath)
}
