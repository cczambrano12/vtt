import type { GridSpec } from '@vtt/shared'

/** Pure geometry for painting a floor; no Pixi, so it can be tested. */

type Ring = readonly (readonly [number, number])[]

export type PaintRing = { points: number[]; floor: boolean }
export type Line = { x1: number; y1: number; x2: number; y2: number }

function signedArea(ring: Ring): number {
  let sum = 0
  for (let index = 0; index < ring.length; index++) {
    const a = ring[index]!
    const b = ring[(index + 1) % ring.length]!
    sum += a[0] * b[1] - b[0] * a[1]
  }
  return sum / 2
}

/**
 * Rings in painting order. A ring inside another is always smaller, so painting
 * from large to small, floor for outlines and rock for holes, gets any nesting
 * right without cutting holes into meshes.
 */
export function paintOrder(rings: readonly Ring[]): PaintRing[] {
  return rings
    .map((ring) => ({ ring, area: signedArea(ring) }))
    .sort((a, b) => Math.abs(b.area) - Math.abs(a.area))
    .map(({ ring, area }) => ({
      points: ring.flatMap(([x, y]) => [x, y]),
      floor: area > 0,
    }))
}

/** Off the line itself, so walls that lie exactly on grid lines do not confuse the scan. */
const NUDGE = 0.013

/** The grid lines that lie on the floor, cut at its walls. */
export function floorGridLines(
  rings: readonly Ring[],
  grid: GridSpec,
  width: number,
  height: number,
): Line[] {
  if (grid.type !== 'square' || !(grid.size > 0) || rings.length === 0) return []
  const lines: Line[] = []
  const scan = (axis: 0 | 1, offset: number, span: number) => {
    const first = Math.ceil((0 - offset) / grid.size)
    const last = Math.floor((span - offset) / grid.size)
    const count = last - first + 1
    if (count <= 0) return
    // Each wall only meets the lines between its ends, so walk the walls once.
    const cuts: number[][] = Array.from({ length: count }, () => [])
    const other = axis === 0 ? 1 : 0
    for (const ring of rings) {
      for (let index = 0; index < ring.length; index++) {
        const a = ring[index]!
        const b = ring[(index + 1) % ring.length]!
        const low = Math.min(a[axis], b[axis])
        const high = Math.max(a[axis], b[axis])
        if (low === high) continue
        const from = Math.max(0, Math.ceil((low - NUDGE - offset) / grid.size) - first)
        const to = Math.min(count - 1, Math.floor((high - NUDGE - offset) / grid.size) - first)
        for (let line = from; line <= to; line++) {
          const at = offset + (first + line) * grid.size + NUDGE
          if (at <= low || at > high) continue
          const t = (at - a[axis]) / (b[axis] - a[axis])
          cuts[line]!.push(a[other] + (b[other] - a[other]) * t)
        }
      }
    }
    cuts.forEach((crossings, line) => {
      const at = offset + (first + line) * grid.size
      crossings.sort((p, q) => p - q)
      for (let index = 0; index + 1 < crossings.length; index += 2) {
        const start = crossings[index]!
        const end = crossings[index + 1]!
        if (end - start < 0.5) continue
        lines.push(
          axis === 0
            ? { x1: at, y1: start, x2: at, y2: end }
            : { x1: start, y1: at, x2: end, y2: at },
        )
      }
    })
  }
  scan(0, grid.offsetX, width)
  scan(1, grid.offsetY, height)
  return lines
}
