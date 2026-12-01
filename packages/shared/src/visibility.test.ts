import { describe, expect, it } from 'vitest'
import type { Point, Wall } from './entities'
import { polygonArea } from './grid'
import {
  buildSegmentIndex,
  cellPitch,
  computeVisibility,
  feetToPixels,
  oneWayBlocks,
  pointInPolygon,
  queryOccluders,
} from './visibility'

let counter = 0
const wall = (points: [number, number][], overrides: Partial<Wall> = {}): Wall => ({
  id: `wal_${(counter++).toString(16).padStart(20, '0')}`,
  sceneId: 'scn_test',
  points,
  kind: 'wall',
  open: false,
  secret: false,
  source: 'manual',
  blocksLight: true,
  blocksMove: true,
  createdAt: 0,
  ...overrides,
})

const visible = (walls: Wall[], origin: Point, radius: number) => {
  const index = buildSegmentIndex(walls)
  return computeVisibility(origin, radius, queryOccluders(index, origin, radius))
}

const round = (polygon: Point[]) =>
  polygon.map((point) => [Math.round(point.x), Math.round(point.y)])

describe('computeVisibility', () => {
  it('golden: an empty room is the light square', () => {
    const polygon = visible([], { x: 500, y: 500 }, 100)
    // Every hit lands on the square; deduplicated, the corners are all there.
    const corners = new Set(round(polygon).map((point) => point.join(',')))
    for (const corner of ['400,400', '600,400', '600,600', '400,600']) {
      expect(corners.has(corner)).toBe(true)
    }
    expect(polygonArea(polygon)).toBeCloseTo(200 * 200, 0)
  })

  it('golden: a wall casts a shadow behind it and nowhere else', () => {
    // Light at (0, 0), wall from (50, -20) to (50, 20).
    const polygon = visible(
      [
        wall([
          [50, -20],
          [50, 20],
        ]),
      ],
      { x: 0, y: 0 },
      200,
    )
    expect(pointInPolygon({ x: 40, y: 0 }, polygon)).toBe(true)
    expect(pointInPolygon({ x: 60, y: 0 }, polygon)).toBe(false)
    expect(pointInPolygon({ x: 150, y: 50 }, polygon)).toBe(false) // inside the shadow wedge
    expect(pointInPolygon({ x: 150, y: 90 }, polygon)).toBe(true) // outside the wedge
    expect(pointInPolygon({ x: -150, y: 0 }, polygon)).toBe(true)
    // The shadow wedge from x=50 to the square edge at x=200, widening 0.4 → 1.6× its height.
    const shadow = ((40 + 160) / 2) * 150
    expect(polygonArea(polygon)).toBeCloseTo(400 * 400 - shadow, -1)
  })

  it('lets light through open doors and windows', () => {
    const door = wall(
      [
        [50, -100],
        [50, 100],
      ],
      { kind: 'door' },
    )
    expect(pointInPolygon({ x: 100, y: 0 }, visible([door], { x: 0, y: 0 }, 200))).toBe(false)
    expect(
      pointInPolygon({ x: 100, y: 0 }, visible([{ ...door, open: true }], { x: 0, y: 0 }, 200)),
    ).toBe(true)
    const window = wall(
      [
        [50, -100],
        [50, 100],
      ],
      { kind: 'window', blocksLight: false },
    )
    expect(pointInPolygon({ x: 100, y: 0 }, visible([window], { x: 0, y: 0 }, 200))).toBe(true)
  })

  it('keeps a light that sits exactly on a wall line lit on both sides', () => {
    const polygon = visible(
      [
        wall([
          [0, -100],
          [0, 100],
        ]),
      ],
      { x: 0, y: 0 },
      150,
    )
    expect(pointInPolygon({ x: 50, y: 10 }, polygon)).toBe(true)
    expect(pointInPolygon({ x: -50, y: 10 }, polygon)).toBe(true)
  })

  it('handles walls that cross the light square edge', () => {
    // A long wall above the light, crossing the square on both sides.
    const polygon = visible(
      [
        wall([
          [-500, -50],
          [500, -50],
        ]),
      ],
      { x: 0, y: 0 },
      100,
    )
    expect(pointInPolygon({ x: 0, y: -40 }, polygon)).toBe(true)
    expect(pointInPolygon({ x: 0, y: -70 }, polygon)).toBe(false)
    expect(pointInPolygon({ x: 90, y: -60 }, polygon)).toBe(false)
    expect(polygonArea(polygon)).toBeCloseTo(200 * 150, -1)
  })

  it('blocks through the shared vertex of a closed room', () => {
    const room = wall([
      [100, 100],
      [300, 100],
      [300, 300],
      [100, 300],
      [100, 100],
    ])
    const polygon = visible([room], { x: 200, y: 200 }, 400)
    expect(pointInPolygon({ x: 290, y: 290 }, polygon)).toBe(true)
    expect(pointInPolygon({ x: 320, y: 320 }, polygon)).toBe(false)
    expect(pointInPolygon({ x: 50, y: 200 }, polygon)).toBe(false)
    expect(polygonArea(polygon)).toBeCloseTo(200 * 200, -1)
  })
})

describe('one-way walls', () => {
  // a→b points right; with y down, the front (left-hand side) is up (y < 0).
  const occluder = { a: { x: -100, y: 0 }, b: { x: 100, y: 0 }, oneWay: true }

  it('passes light from the front and blocks it from behind', () => {
    expect(oneWayBlocks(occluder, { x: 0, y: -50 })).toBe(false)
    expect(oneWayBlocks(occluder, { x: 0, y: 50 })).toBe(true)
  })

  it('shadows only when the light is behind it', () => {
    const oneWay = wall(
      [
        [-100, 0],
        [100, 0],
      ],
      { kind: 'oneWay', blocksMove: false },
    )
    expect(pointInPolygon({ x: 0, y: 40 }, visible([oneWay], { x: 0, y: -50 }, 200))).toBe(true)
    expect(pointInPolygon({ x: 0, y: -40 }, visible([oneWay], { x: 0, y: 50 }, 200))).toBe(false)
  })
})

describe('segment index', () => {
  it('returns only occluders near the light and skips non-blocking walls', () => {
    const near = wall([
      [100, 100],
      [150, 100],
    ])
    const far = wall([
      [5000, 5000],
      [5100, 5000],
    ])
    const open = wall(
      [
        [120, 120],
        [140, 140],
      ],
      { kind: 'door', open: true },
    )
    const index = buildSegmentIndex([near, far, open])
    expect(index.all).toHaveLength(2)
    const found = queryOccluders(index, { x: 120, y: 120 }, 100)
    expect(found).toHaveLength(1)
    expect(found[0]!.a).toEqual({ x: 100, y: 100 })
  })

  it('computes a 600 px light among 2000 segments quickly', () => {
    const walls: Wall[] = []
    for (let index = 0; index < 400; index++) {
      const x = (index % 20) * 150
      const y = Math.floor(index / 20) * 150
      walls.push(
        wall([
          [x, y],
          [x + 40, y],
          [x + 40, y + 30],
          [x + 80, y + 30],
          [x + 80, y + 60],
          [x + 120, y + 60],
        ]),
      )
    }
    const index = buildSegmentIndex(walls)
    expect(index.all).toHaveLength(2000)
    const start = performance.now()
    const origin = { x: 1500, y: 1500 }
    const polygon = computeVisibility(origin, 600, queryOccluders(index, origin, 600))
    const ms = performance.now() - start
    expect(polygon.length).toBeGreaterThan(10)
    expect(ms).toBeLessThan(150)
  })
})

describe('computeVisibility against brute force', () => {
  // Every point of the polygon must be the nearest hit in its direction, tested
  // against all segments: the sector index may only skip what cannot be hit.
  let seed = 20_26
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed / 2 ** 32
  }
  const nearest = (origin: Point, angle: number, segments: [Point, Point][]) => {
    const dx = Math.cos(angle)
    const dy = Math.sin(angle)
    let best = Infinity
    for (const [a, b] of segments) {
      const sx = b.x - a.x
      const sy = b.y - a.y
      const d = dx * sy - dy * sx
      if (Math.abs(d) < 1e-12) continue
      const t = ((a.x - origin.x) * sy - (a.y - origin.y) * sx) / d
      const u = ((a.x - origin.x) * dy - (a.y - origin.y) * dx) / d
      if (t > 1e-6 && u >= -1e-9 && u <= 1 + 1e-9) best = Math.min(best, t)
    }
    return best
  }
  const check = (origin: Point, radius: number, walls: Wall[]) => {
    const { x, y } = origin
    const box: Point[] = [
      { x: x - radius, y: y - radius },
      { x: x + radius, y: y - radius },
      { x: x + radius, y: y + radius },
      { x: x - radius, y: y + radius },
    ]
    const segments: [Point, Point][] = box.map((corner, i) => [corner, box[(i + 1) % 4]!])
    const occluders = queryOccluders(buildSegmentIndex(walls), origin, radius)
    for (const occluder of occluders) segments.push([occluder.a, occluder.b])
    let worst = 0
    for (const point of computeVisibility(origin, radius, occluders)) {
      const reach = Math.hypot(point.x - x, point.y - y)
      const expected = nearest(origin, Math.atan2(point.y - y, point.x - x), segments)
      worst = Math.max(worst, reach - expected)
    }
    return worst
  }

  it('never shines past a wall, whatever the walls', () => {
    for (let round = 0; round < 150; round++) {
      const walls = Array.from({ length: 1 + Math.floor(random() * 60) }, () => {
        const x = random() * 1000
        const y = random() * 1000
        const reach = random() < 0.3 ? 3 : 400
        return wall([
          [x, y],
          [x + (random() - 0.5) * reach, y + (random() - 0.5) * reach],
        ])
      })
      const origin = { x: random() * 1000, y: random() * 1000 }
      expect(check(origin, 100 + random() * 600, walls)).toBeLessThan(0.5)
    }
  })

  it('holds for lights on and next to walls, all the way round', () => {
    for (let round = 0; round < 360; round++) {
      const angle = (round / 360) * Math.PI * 2
      const c = Math.cos(angle)
      const s = Math.sin(angle)
      for (const gap of [0.5, 1.01, 40]) {
        const line = wall([
          [500 + c * gap - s * 300, 500 + s * gap + c * 300],
          [500 + c * gap + s * 300, 500 + s * gap - c * 300],
        ])
        expect(check({ x: 500, y: 500 }, 500, [line])).toBeLessThan(0.5)
      }
    }
  })

  it('stays fast where walls are dense', () => {
    const walls = Array.from({ length: 2000 }, () => {
      const x = random() * 1200
      const y = random() * 1200
      return wall([
        [x, y],
        [x + (random() - 0.5) * 40, y + (random() - 0.5) * 40],
      ])
    })
    const occluders = queryOccluders(buildSegmentIndex(walls), { x: 600, y: 600 }, 600)
    computeVisibility({ x: 600, y: 600 }, 600, occluders)
    const start = performance.now()
    computeVisibility({ x: 600, y: 600 }, 600, occluders)
    // About 3 ms here; testing every ray against every wall takes ten times that.
    expect(performance.now() - start).toBeLessThan(60)
  })
})

describe('light sizing', () => {
  it('measures squares by edge and hexes by width', () => {
    expect(cellPitch({ type: 'square', size: 100 })).toBe(100)
    expect(cellPitch({ type: 'hex', size: 100 })).toBeCloseTo(173.2, 1)
    expect(feetToPixels(30, { type: 'square', size: 100 })).toBe(600)
  })
})
