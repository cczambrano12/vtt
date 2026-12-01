import {
  buildSegmentIndex,
  computeVisibility,
  firstBlockingWall,
  pointInPolygon,
  queryOccluders,
  WALL_DEFAULTS,
  type DrawMode,
  type DrawShape,
  type Wall,
} from '@vtt/shared'
import { describe, expect, it } from 'vitest'
import type { Pair, Ring } from '../src/mapping/boolean'
import { contourLines } from '../src/mapping/contour'
import { diffWalls, segmentKey, WALL_CHUNK, type DerivedWall } from '../src/mapping/diff'
import {
  applyStroke,
  cropFloor,
  onFloor,
  pointCount,
  ringArea,
  type Canvas,
  type Floor,
} from '../src/mapping/floor'
import { openingsOf, type Opening } from '../src/mapping/openings'
import { shapeRings } from '../src/mapping/shapes'

const canvas: Canvas = { width: 2000, height: 2000, cellSize: 100 }
type Stroke = { mode: DrawMode; shape: DrawShape }

const rect = (x: number, y: number, w: number, h: number): DrawShape => ({
  type: 'rect',
  x,
  y,
  w,
  h,
})
const circle = (x: number, y: number, radius: number): DrawShape => ({
  type: 'brush',
  points: [[x, y]],
  radius,
})
const carve = (shape: DrawShape): Stroke => ({ mode: 'carve', shape })
const fill = (shape: DrawShape): Stroke => ({ mode: 'fill', shape })
const draw = (strokes: Stroke[], on: Canvas = canvas): Floor =>
  strokes.reduce<Floor>((floor, s) => applyStroke(floor, s.mode, s.shape, on) ?? floor, [])
const areas = (floor: Floor) => floor.map((ring) => Math.round(ringArea(ring)))
const corners = (ring: Ring) => new Set(ring.map((point) => point.join(',')))

const asWalls = (lines: Pair[][], overrides: Partial<Wall> = {}): Wall[] =>
  lines.map((points, index) => ({
    id: `w${index}`,
    sceneId: 's',
    points,
    kind: 'wall',
    ...WALL_DEFAULTS.wall,
    secret: false,
    source: 'manual',
    createdAt: 0,
    ...overrides,
  }))
const wallsOf = (floor: Floor, openings: Opening[] = []) =>
  asWalls(contourLines(floor, openings, canvas.cellSize))
const lit = (walls: Wall[], from: Pair, to: Pair, radius = 1500) => {
  const origin = { x: from[0], y: from[1] }
  const polygon = computeVisibility(
    origin,
    radius,
    queryOccluders(buildSegmentIndex(walls), origin, radius),
  )
  return pointInPolygon({ x: to[0], y: to[1] }, polygon)
}
const blocked = (walls: Wall[], from: Pair, to: Pair) =>
  firstBlockingWall({ x: from[0], y: from[1] }, { x: to[0], y: to[1] }, walls) !== null

describe('carving rooms', () => {
  it('turns a rectangle into exactly its four corners', () => {
    expect(draw([carve(rect(100, 200, 300, 400))])).toEqual([
      [
        [100, 200],
        [400, 200],
        [400, 600],
        [100, 600],
      ],
    ])
  })

  it('combines overlapping rectangles into one outline', () => {
    const floor = draw([carve(rect(0, 0, 300, 300)), carve(rect(200, 200, 300, 300))])
    expect(floor).toHaveLength(1)
    expect(floor[0]).toHaveLength(8)
    expect(areas(floor)).toEqual([170_000])
  })

  it('merges rooms that share an edge, leaving no vertices on straight walls', () => {
    const whole = draw([carve(rect(0, 0, 300, 100))])
    expect(draw([carve(rect(0, 0, 100, 100)), carve(rect(100, 0, 200, 100))])).toEqual(whole)
  })

  it('merges rooms that share part of an edge', () => {
    const floor = draw([carve(rect(0, 0, 100, 100)), carve(rect(100, 50, 100, 100))])
    expect(floor).toHaveLength(1)
    expect(areas(floor)).toEqual([20_000])
  })

  it('keeps rooms that touch at one corner apart: no light, no way through', () => {
    const floor = draw([carve(rect(100, 100, 300, 300)), carve(rect(400, 400, 300, 300))])
    expect(areas(floor)).toEqual([90_000, 90_000])
    const walls = wallsOf(floor)
    expect(blocked(walls, [250, 250], [550, 550])).toBe(true)
    for (const to of [
      [405, 405],
      [450, 460],
      [550, 550],
    ] as Pair[]) {
      expect(lit(walls, [250, 250], to)).toBe(false)
    }
  })

  it('reports no change for a room inside a room, or rock filled with rock', () => {
    const floor = draw([carve(rect(0, 0, 500, 500))])
    expect(applyStroke(floor, 'carve', rect(100, 100, 100, 100), canvas)).toBeNull()
    expect(applyStroke(floor, 'fill', rect(900, 900, 100, 100), canvas)).toBeNull()
    expect(applyStroke([], 'fill', circle(500, 500, 100), canvas)).toBeNull()
  })

  it('is the same floor whatever order rooms are carved in', () => {
    const strokes = [
      carve(rect(0, 0, 300, 300)),
      carve(circle(350, 350, 180)),
      carve(rect(300, 100, 500, 100)),
    ]
    const floor = draw(strokes)
    expect(draw([...strokes].reverse())).toEqual(floor)
    expect(draw([...strokes, ...strokes])).toEqual(floor)
  })

  it('clips to the canvas and still walls the edge', () => {
    const floor = draw([carve(rect(-500, -500, 700, 700))])
    expect(areas(floor)).toEqual([40_000])
    expect(blocked(wallsOf(floor), [100, 100], [-100, 100])).toBe(true)
    expect(applyStroke([], 'carve', rect(-500, 0, 400, 400), canvas)).toBeNull()
  })

  it('ignores specks too small to be rooms', () => {
    expect(applyStroke([], 'carve', rect(10, 10, 5, 5), canvas)).toBeNull()
  })
})

describe('filling rock back in', () => {
  it('makes a column: a hole with its own closed wall', () => {
    const floor = draw([carve(rect(0, 0, 500, 500)), fill(rect(200, 200, 100, 100))])
    expect(areas(floor).sort((a, b) => a - b)).toEqual([-10_000, 250_000])
    const walls = wallsOf(floor)
    expect(walls).toHaveLength(2)
    for (const wall of walls) expect(wall.points[0]).toEqual(wall.points[wall.points.length - 1])
    expect(lit(walls, [50, 250], [450, 250])).toBe(false)
    expect(lit(walls, [50, 50], [450, 50])).toBe(true)
  })

  it('splits a room in two with walls on both sides', () => {
    const floor = draw([carve(rect(0, 0, 500, 300)), fill(rect(200, 0, 100, 300))])
    expect(areas(floor)).toEqual([60_000, 60_000])
    const walls = wallsOf(floor)
    expect(blocked(walls, [100, 150], [250, 150])).toBe(true)
    expect(blocked(walls, [400, 150], [250, 150])).toBe(true)
  })

  it('leaves nothing after filling everything', () => {
    const floor = draw([
      carve(rect(0, 0, 500, 500)),
      carve(circle(900, 900, 200)),
      fill(rect(0, 0, 2000, 2000)),
    ])
    expect(floor).toEqual([])
  })

  it('keeps islands inside filled holes', () => {
    const floor = draw([
      carve(rect(0, 0, 500, 500)),
      fill(rect(100, 100, 300, 300)),
      carve(rect(200, 200, 100, 100)),
    ])
    expect(areas(floor).sort((a, b) => a - b)).toEqual([-90_000, 10_000, 250_000])
    expect(onFloor(floor, 50, 50)).toBe(true)
    expect(onFloor(floor, 150, 150)).toBe(false)
    expect(onFloor(floor, 250, 250)).toBe(true)
  })

  it('seals columns that touch at a corner', () => {
    const floor = draw([
      carve(rect(0, 0, 600, 600)),
      fill(rect(200, 200, 100, 100)),
      fill(rect(300, 300, 100, 100)),
    ])
    expect(blocked(wallsOf(floor), [350, 250], [250, 350])).toBe(true)
  })

  it('is undone by carving the same shape: no leftover vertices', () => {
    const room = draw([carve(rect(0, 0, 1000, 600))])
    for (const shape of [rect(200, 100, 300, 500), circle(500, 560, 173.21)]) {
      const filled = applyStroke(room, 'fill', shape, canvas)!
      expect(filled).not.toEqual(room)
      expect(draw([carve(rect(0, 0, 1000, 600)), fill(shape), carve(shape)]).length).toBe(1)
      const again = applyStroke(filled, 'carve', rect(0, 0, 1000, 600), canvas)
      expect(again).toEqual(room)
    }
  })
})

describe('circles and brushes', () => {
  it('approximates a circle within tolerance', () => {
    const floor = draw([carve(circle(500, 500, 250))])
    expect(floor).toHaveLength(1)
    for (const [x, y] of floor[0]!) {
      expect(Math.abs(Math.hypot(x - 500, y - 500) - 250)).toBeLessThan(0.02)
    }
    const perfect = Math.PI * 250 ** 2
    expect(Math.abs(ringArea(floor[0]!) - perfect) / perfect).toBeLessThan(0.01)
  })

  it('joins a circle to a room, keeping the room corners exact', () => {
    const floor = draw([carve(rect(0, 0, 500, 500)), carve(circle(500, 250, 150))])
    expect(floor).toHaveLength(1)
    const points = corners(floor[0]!)
    for (const corner of ['0,0', '500,0', '500,500', '0,500']) expect(points).toContain(corner)
    expect(points).toContain('650,250')
    expect(onFloor(floor, 500, 250)).toBe(true)
  })

  it('leaves no sliver when a circle is tangent to a wall', () => {
    for (const floor of [
      draw([carve(rect(0, 0, 500, 500)), carve(circle(250, 250, 250))]),
      draw([carve(rect(0, 0, 500, 500)), carve(circle(250, 400, 100))]),
    ]) {
      expect(areas(floor)).toEqual([250_000])
      expect(floor[0]).toHaveLength(4)
    }
    const outside = draw([carve(rect(0, 0, 500, 500)), carve(circle(600, 250, 100))])
    for (const ring of outside) {
      expect(Math.abs(ringArea(ring))).toBeGreaterThan(1000)
      for (let i = 0; i < ring.length; i++) {
        expect(ring[i]).not.toEqual(ring[(i + 1) % ring.length])
      }
    }
  })

  it('sweeps a brush along its path', () => {
    const shape: DrawShape = {
      type: 'brush',
      points: [
        [200, 200],
        [800, 200],
        [800, 700],
      ],
      radius: 80,
    }
    const floor = draw([carve(shape)])
    expect(floor).toHaveLength(1)
    for (const [x, y] of [
      [130, 200],
      [500, 270],
      [870, 450],
      [800, 770],
    ] as Pair[]) {
      expect(onFloor(floor, x, y)).toBe(true)
    }
    for (const [x, y] of [
      [500, 290],
      [700, 400],
      [800, 790],
    ] as Pair[]) {
      expect(onFloor(floor, x, y)).toBe(false)
    }
  })

  it('leaves a column inside a brush loop', () => {
    const loop = Array.from({ length: 41 }, (_, i): Pair => {
      const angle = (i / 40) * Math.PI * 2
      return [600 + 300 * Math.cos(angle), 600 + 300 * Math.sin(angle)]
    })
    const floor = draw([carve({ type: 'brush', points: loop, radius: 60 })])
    expect(floor).toHaveLength(2)
    expect(onFloor(floor, 600, 600)).toBe(false)
    expect(onFloor(floor, 900, 600)).toBe(true)
  })

  it('leaves no rounding kinks on a curve that was cut and carved again', () => {
    const cave = circle(503.17, 498.41, 271.3)
    const floor = draw([carve(cave)])
    for (const cut of [rect(300, 100, 100, 900), circle(700, 600, 133.3), rect(0, 537, 900, 61)]) {
      const again = draw([carve(cave), fill(cut), carve(cave)])
      expect(again).toHaveLength(1)
      // The two cut points of each crossing must not stay behind as vertices.
      expect(again[0]!.length).toBe(floor[0]!.length)
    }
  })

  it('treats a brush that did not move as a stamp', () => {
    expect(
      shapeRings({
        type: 'brush',
        points: [
          [50, 50],
          [50, 50],
        ],
        radius: 40,
      }),
    ).toEqual(shapeRings(circle(50, 50, 40)))
  })
})

describe('cropFloor', () => {
  it('cuts the floor at a smaller canvas and keeps it on a bigger one', () => {
    const floor = draw([carve(rect(0, 0, 1000, 300))])
    expect(areas(cropFloor(floor, { ...canvas, width: 600 }))).toEqual([180_000])
    expect(cropFloor(floor, { ...canvas, width: 4000 })).toEqual(floor)
  })
})

describe('openings', () => {
  const room = draw([carve(rect(100, 100, 400, 400))])
  const total = (lines: Pair[][]) =>
    lines.reduce(
      (sum, line) =>
        sum +
        line
          .slice(1)
          .reduce((s, p, i) => s + Math.hypot(p[0] - line[i]![0], p[1] - line[i]![1]), 0),
      0,
    )

  it('cuts exactly the stretch a door covers', () => {
    const lines = contourLines(room, [{ a: [200, 100], b: [300, 100] }], 100)
    expect(lines).toHaveLength(1)
    expect(total(lines)).toBeCloseTo(1500, 6)
    expect(new Set([lines[0]![0]!.join(), lines[0]!.at(-1)!.join()])).toEqual(
      new Set(['200,100', '300,100']),
    )
  })

  it('works whichever way the door was drawn, and across the ring start', () => {
    const forward = contourLines(room, [{ a: [200, 100], b: [300, 100] }], 100)
    expect(contourLines(room, [{ a: [300, 100], b: [200, 100] }], 100)).toEqual(forward)
    // [100, 100] is where the ring starts.
    const corner = contourLines(room, [{ a: [100, 140], b: [140, 100] }], 100)
    expect(total(corner)).toBeCloseTo(1520, 6)
  })

  it('lets light and tokens through an open door, and only an open one', () => {
    const floor = draw([
      carve(rect(0, 0, 300, 300)),
      carve(rect(300, 100, 100, 100)),
      carve(rect(400, 0, 300, 300)),
      fill(rect(300, 100, 50, 100)),
    ])
    const door = (open: boolean, x: number) =>
      asWalls(
        [
          [
            [x, 100],
            [x, 200],
          ],
        ],
        { kind: 'door', open },
      )
    const closed = door(false, 300)
    const walls = wallsOf(floor, openingsOf(closed))
    expect(blocked([...walls, ...door(false, 300)], [250, 150], [310, 150])).toBe(true)
    expect(blocked([...walls, ...door(true, 300)], [250, 150], [310, 150])).toBe(false)
    expect(lit([...walls, ...door(true, 300)], [250, 150], [340, 150])).toBe(true)
    expect(lit([...walls, ...door(false, 300)], [250, 150], [340, 150])).toBe(false)
  })

  it('leaves the wall whole for a door across a corridor mouth', () => {
    const floor = draw([carve(rect(0, 0, 300, 300)), carve(rect(300, 100, 400, 100))])
    const lines = contourLines(floor, [{ a: [300, 100], b: [300, 200] }], 100)
    expect(lines).toEqual(contourLines(floor, [], 100))
  })

  it('ignores doors away from the wall', () => {
    const away: Opening[] = [
      { a: [200, 130], b: [300, 130] },
      { a: [200, 100], b: [300, 150] },
      { a: [200, 100], b: [200, 100] },
    ]
    expect(contourLines(room, away, 100)).toEqual(contourLines(room, [], 100))
  })

  it('seals the crack when a door is drawn a little off the wall', () => {
    const [line] = contourLines(room, [{ a: [200, 103], b: [300, 98] }], 100)
    expect(new Set([line![0]!.join(), line!.at(-1)!.join()])).toEqual(
      new Set(['200,103', '300,98']),
    )
  })

  it('cuts curved walls', () => {
    const cave = draw([carve(circle(600, 600, 300))])
    const at = (angle: number): Pair => [600 + 300 * Math.cos(angle), 600 + 300 * Math.sin(angle)]
    const lines = contourLines(cave, [{ a: at(0.2), b: at(0.55) }], 100)
    expect(lines).toHaveLength(1)
    const full = total(contourLines(cave, [], 100))
    expect(full - total(lines)).toBeGreaterThan(90)
    expect(full - total(lines)).toBeLessThan(115)
  })

  it('joins overlapping doors, including over the ring start', () => {
    const doors: Opening[] = [
      { a: [200, 100], b: [300, 100] },
      { a: [250, 100], b: [350, 100] },
      { a: [100, 150], b: [100, 100] },
      { a: [100, 120], b: [100, 250] },
    ]
    const lines = contourLines(room, doors, 100)
    expect(lines).toHaveLength(2)
    expect(total(lines)).toBeCloseTo(1600 - 150 - 150, 6)
  })

  it('joins a door over the ring start with one after it', () => {
    const lines = contourLines(
      room,
      [
        { a: [100, 140], b: [140, 100] },
        { a: [120, 100], b: [240, 100] },
      ],
      100,
    )
    expect(lines).toHaveLength(1)
    expect(total(lines)).toBeCloseTo(1600 - 40 - 140, 6)
  })

  it('agrees with a brute-force check for random doors', () => {
    const next = random(4242)
    // Positions along the 1600 px outline, clockwise from [100, 100].
    const at = (d: number): Pair => {
      const along = ((d % 1600) + 1600) % 1600
      const t = along % 400
      const side = Math.floor(along / 400)
      return (
        [
          [100 + t, 100],
          [500, 100 + t],
          [500 - t, 500],
          [100, 500 - t],
        ] as Pair[]
      )[side]!
    }
    for (let round = 0; round < 300; round++) {
      const spans = Array.from({ length: 1 + Math.floor(next() * 6) }, () => {
        const start = Math.floor(next() * 1600)
        return { start, end: start + 5 + Math.floor(next() * 300) }
      })
      const doors = spans.map(({ start, end }) =>
        next() < 0.5 ? { a: at(start), b: at(end) } : { a: at(end), b: at(start) },
      )
      const lines = contourLines(room, doors, 100)
      // A span that bends round a corner too sharply is not a door in this wall.
      const real = spans.filter(({ start, end }) => {
        const [a, b] = [at(start), at(end)]
        return end - start <= 1.5 * Math.hypot(a[0] - b[0], a[1] - b[1])
      })
      for (let d = 0.5; d < 1600; d += 1) {
        const [x, y] = at(d)
        const gap = real.some(({ start, end }) => [d, d + 1600].some((e) => e > start && e < end))
        const wall = lines.some((line) =>
          line.slice(1).some((b, i) => {
            const a = line[i]!
            return (
              x >= Math.min(a[0], b[0]) &&
              x <= Math.max(a[0], b[0]) &&
              y >= Math.min(a[1], b[1]) &&
              y <= Math.max(a[1], b[1])
            )
          }),
        )
        if (wall === gap) throw new Error(`round ${round}, ${d}: ${JSON.stringify(spans)}`)
      }
    }
  })

  it('gives no walls when doors cover everything', () => {
    const doors: Opening[] = [
      { a: [100, 100], b: [500, 100] },
      { a: [500, 100], b: [500, 500] },
      { a: [500, 500], b: [100, 500] },
      { a: [100, 500], b: [100, 100] },
    ]
    expect(contourLines(room, doors, 100)).toEqual([])
  })

  it('only counts doors, windows and one-way walls', () => {
    const points: Pair[] = [
      [0, 0],
      [5, 5],
    ]
    const kinds = ['wall', 'door', 'window', 'oneWay'] as const
    expect(openingsOf(kinds.map((kind) => ({ kind, points })))).toHaveLength(3)
  })
})

/* ------------------------------- wall diff ------------------------------- */

const keysOf = (lines: Iterable<readonly Pair[]>) => {
  const keys: string[] = []
  for (const line of lines) {
    for (let i = 1; i < line.length; i++) keys.push(segmentKey(line[i - 1]!, line[i]!))
  }
  return keys.sort()
}
let nextId = 0
function applyDiff(walls: Map<string, DerivedWall>, lines: Pair[][]) {
  const diff = diffWalls(walls.values(), lines)
  for (const id of diff.del) walls.delete(id)
  for (const points of diff.put) {
    const id = `d${nextId++}`
    walls.set(id, { id, points })
  }
  return diff
}

describe('diffWalls', () => {
  it('changes nothing when nothing changed', () => {
    const walls = new Map<string, DerivedWall>()
    const lines = contourLines(draw([carve(circle(500, 500, 300))]), [], 100)
    applyDiff(walls, lines)
    expect(diffWalls(walls.values(), lines)).toEqual({ put: [], del: [] })
  })

  it('leaves other rooms alone', () => {
    const walls = new Map<string, DerivedWall>()
    const one = [carve(rect(0, 0, 300, 300))]
    applyDiff(walls, contourLines(draw(one), [], 100))
    const before = [...walls.keys()]
    const diff = applyDiff(
      walls,
      contourLines(draw([...one, carve(rect(800, 800, 200, 200))]), [], 100),
    )
    expect(diff.del).toEqual([])
    expect(diff.put).toHaveLength(1)
    expect([...walls.keys()]).toEqual(expect.arrayContaining(before))
  })

  it('splits long outlines into chunks', () => {
    const teeth = Array.from({ length: 20 }, (_, i) => carve(rect(i * 100, 0, 50, 100)))
    const lines = contourLines(draw([carve(rect(0, 100, 2000, 100)), ...teeth]), [], 100)
    expect(lines).toHaveLength(1)
    const { put } = diffWalls([], lines)
    expect(put.length).toBe(Math.ceil((lines[0]!.length - 1) / WALL_CHUNK))
    for (const line of put) expect(line.length).toBeLessThanOrEqual(WALL_CHUNK + 1)
    expect(keysOf(put)).toEqual(keysOf(lines))
  })

  it('joins the new run of a closed outline across its first point', () => {
    const square: Pair[] = [
      [0, 0],
      [100, 0],
      [100, 100],
      [0, 100],
      [0, 0],
    ]
    const diff = diffWalls([{ id: 'kept', points: [square[1]!, square[2]!] }], [square])
    expect(diff).toEqual({
      put: [
        [
          [100, 100],
          [0, 100],
          [0, 0],
          [100, 0],
        ],
      ],
      del: [],
    })
  })

  it('rebuilds an outline that fell into too many pieces', () => {
    const line = Array.from({ length: 41 }, (_, i): Pair => [i * 10, (i % 2) * 10])
    const pieces = line
      .slice(1)
      .map((point, i): DerivedWall => ({ id: `p${i}`, points: [line[i]!, point] }))
    const diff = diffWalls(pieces, [line])
    expect(diff.del).toHaveLength(40)
    expect(diff.put.map((run) => run.length)).toEqual([33, 9])
  })

  it('deletes every wall when the floor is gone', () => {
    const walls = new Map<string, DerivedWall>()
    applyDiff(walls, contourLines(draw([carve(rect(0, 0, 300, 300))]), [], 100))
    applyDiff(walls, [])
    expect(walls.size).toBe(0)
  })

  it('replaces walls that duplicate each other', () => {
    const line: Pair[] = [
      [0, 0],
      [100, 0],
    ]
    const diff = diffWalls(
      [
        { id: 'a', points: line },
        { id: 'b', points: [...line].reverse() },
      ],
      [line],
    )
    expect(diff).toEqual({ put: [], del: ['b'] })
  })
})

/* --------------------------------- fuzz ---------------------------------- */

function random(seed: number) {
  let state = seed
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 2 ** 32
  }
}

function randomStroke(next: () => number, size: number, cell: number): Stroke {
  const mode: DrawMode = next() < 0.25 ? 'fill' : 'carve'
  const kind = next()
  if (kind < 0.5) {
    const at = () => Math.floor((next() * size) / cell) * cell
    const span = () => (1 + Math.floor(next() * 5)) * cell
    return { mode, shape: rect(at(), at(), span(), span()) }
  }
  const radius = cell * (0.5 + next() * 2)
  if (kind < 0.8) return { mode, shape: circle(next() * size, next() * size, radius) }
  let x = next() * size
  let y = next() * size
  const points = Array.from({ length: 2 + Math.floor(next() * 8) }, (): Pair => {
    x += (next() - 0.5) * cell * 4
    y += (next() - 0.5) * cell * 4
    return [x, y]
  })
  return { mode, shape: { type: 'brush', points, radius: radius / 2 } }
}

/** Signed clearance of a point from a stroke: negative inside, positive outside. */
function clearance(shape: DrawShape, x: number, y: number): number {
  if (shape.type === 'rect') {
    const dx = Math.max(shape.x - x, x - shape.x - shape.w)
    const dy = Math.max(shape.y - y, y - shape.y - shape.h)
    return dx > 0 && dy > 0 ? Math.hypot(dx, dy) : Math.max(dx, dy)
  }
  let best = Infinity
  const points = shape.points
  for (let i = 0; i < points.length; i++) {
    const a = points[Math.max(0, i - 1)]!
    const b = points[i]!
    const dx = b[0] - a[0]
    const dy = b[1] - a[1]
    const lengthSq = dx * dx + dy * dy
    const t =
      lengthSq === 0 ? 0 : Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / lengthSq))
    best = Math.min(best, Math.hypot(x - a[0] - dx * t, y - a[1] - dy * t))
  }
  return best - shape.radius
}

describe('fuzz', () => {
  it.each([
    [1, 100],
    [2, 100],
    [3, 37.3],
    [4, 70],
    [5, 100],
  ])('seed %i, %f px cells: floor, walls and diffs agree with the strokes', (seed, cell) => {
    const next = random(seed * 7919)
    const size = cell * 30
    const on: Canvas = { width: size, height: size, cellSize: cell }
    const strokes: Stroke[] = []
    const walls = new Map<string, DerivedWall>()
    let floor: Floor = []

    for (let step = 0; step < 150; step++) {
      const stroke = randomStroke(next, size, cell)
      strokes.push(stroke)
      const after = applyStroke(floor, stroke.mode, stroke.shape, on)
      if (!after) continue
      floor = after

      const lines = contourLines(floor, [], cell)
      const diff = applyDiff(walls, lines)
      // Walls are exactly the contour: every segment once, nothing else.
      expect(keysOf([...walls.values()].map((wall) => wall.points))).toEqual(keysOf(lines))
      expect(diff.put.length + diff.del.length).toBeLessThan(1000)
      for (const line of lines) {
        expect(line.length).toBeGreaterThanOrEqual(4)
        expect(line[0]).toEqual(line[line.length - 1])
        for (const [x, y] of line) {
          expect(x >= 0 && x <= size + 0.01 && y >= 0 && y <= size + 0.01).toBe(true)
        }
      }
    }

    let checked = 0
    for (let sample = 0; sample < 3000; sample++) {
      const x = next() * size
      const y = next() * size
      let expected = false
      let close = false
      for (const { mode, shape } of strokes) {
        const distance = clearance(shape, x, y)
        // Too near an edge to call: the circle tolerance is up to 2 px.
        if (Math.abs(distance) < 2.5) close = true
        if (distance < 0) expected = mode === 'carve'
      }
      if (close || x < 1 || y < 1 || x > size - 1 || y > size - 1) continue
      checked += 1
      if (onFloor(floor, x, y) !== expected) {
        expect.soft(`${x},${y}`, 'sample disagrees with the strokes').toBe('agreement')
      }
    }
    expect(checked).toBeGreaterThan(800)
    expect(pointCount(floor)).toBeGreaterThan(50)
  })
})
