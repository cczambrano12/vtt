import type { Pair } from './boolean'

/**
 * Turns "the walls should now be these lines" into the fewest wall changes.
 * Walls whose every segment still exists stay as they are, with their ids, so
 * a stroke in one room does not resend (or relight) the rest of the dungeon.
 */

export type DerivedWall = { id: string; points: Pair[] }
export type WallDiff = { put: Pair[][]; del: string[] }

/**
 * Segments per stored wall. Lights are invalidated by the bounds of a changed
 * wall, so one wall around a whole dungeon would relight everything.
 */
export const WALL_CHUNK = 32

/** Rebuild from scratch when there are this many times more walls than needed. */
const FRAGMENTATION = 2
const FRAGMENTATION_SLACK = 8

export function diffWalls(existing: Iterable<DerivedWall>, lines: readonly Pair[][]): WallDiff {
  const wanted = new Set<string>()
  for (const line of lines) eachSegment(line, (a, b) => wanted.add(segmentKey(a, b)))

  const covered = new Set<string>()
  const del: string[] = []
  const kept: string[] = []
  for (const wall of existing) {
    const keys: string[] = []
    eachSegment(wall.points, (a, b) => keys.push(segmentKey(a, b)))
    const valid =
      keys.length > 0 &&
      keys.every((key) => wanted.has(key) && !covered.has(key)) &&
      new Set(keys).size === keys.length
    if (!valid) {
      del.push(wall.id)
      continue
    }
    for (const key of keys) covered.add(key)
    kept.push(wall.id)
  }

  const put = lines.flatMap((line) => uncovered(line, covered)).flatMap(chunk)
  const ideal = lines.reduce((sum, line) => sum + Math.ceil((line.length - 1) / WALL_CHUNK), 0)
  if (kept.length > 0 && kept.length + put.length > ideal * FRAGMENTATION + FRAGMENTATION_SLACK) {
    return { put: lines.flatMap(chunk), del: [...del, ...kept] }
  }
  return { put, del }
}

/** The runs of a line that no kept wall covers, in order. */
function uncovered(line: Pair[], covered: ReadonlySet<string>): Pair[][] {
  const runs: Pair[][] = []
  let run: Pair[] | null = null
  eachSegment(line, (a, b) => {
    if (covered.has(segmentKey(a, b))) {
      run = null
      return
    }
    if (run) run.push(b)
    else runs.push((run = [a, b]))
  })
  // A closed line that starts mid-run: join its last run onto its first.
  const first = runs[0]
  const last = runs[runs.length - 1]
  if (first && last && first !== last && isClosed(line)) {
    if (same(last[last.length - 1]!, line[0]!) && same(first[0]!, line[0]!)) {
      runs.pop()
      runs[0] = [...last, ...first.slice(1)]
    }
  }
  return runs
}

function chunk(line: Pair[]): Pair[][] {
  const chunks: Pair[][] = []
  for (let start = 0; start < line.length - 1; start += WALL_CHUNK) {
    chunks.push(line.slice(start, start + WALL_CHUNK + 1))
  }
  return chunks
}

function eachSegment(line: readonly Pair[], visit: (a: Pair, b: Pair) => void): void {
  for (let index = 1; index < line.length; index++) visit(line[index - 1]!, line[index]!)
}

const same = (a: Pair, b: Pair) => a[0] === b[0] && a[1] === b[1]
const isClosed = (line: readonly Pair[]) =>
  line.length > 2 && same(line[0]!, line[line.length - 1]!)

/** Direction-independent: a wall is the same wall drawn either way. */
export function segmentKey(a: Pair, b: Pair): string {
  const forward = a[0] < b[0] || (a[0] === b[0] && a[1] <= b[1])
  const [p, q] = forward ? [a, b] : [b, a]
  return `${p[0]},${p[1]}|${q[0]},${q[1]}`
}
