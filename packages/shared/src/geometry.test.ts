import { describe, expect, it } from 'vitest'
import type { Wall } from './entities'
import {
  closestPointOnSegment,
  distanceToSegment,
  firstBlockingWall,
  insertVertex,
  removeVertex,
  segmentIntersection,
  splitPolyline,
  wallBlocksLight,
  wallBlocksMovement,
  wallSegments,
} from './geometry'

const wall = (points: [number, number][], overrides: Partial<Wall> = {}): Wall => ({
  id: `wal_${points.flat().join('_')}`,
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

describe('segmentIntersection', () => {
  it('finds a crossing and its parameters', () => {
    const hit = segmentIntersection(
      { x: 0, y: 0 },
      { x: 10, y: 10 },
      { x: 0, y: 10 },
      { x: 10, y: 0 },
    )
    expect(hit?.point).toEqual({ x: 5, y: 5 })
    expect(hit?.t).toBeCloseTo(0.5)
    expect(hit?.u).toBeCloseTo(0.5)
  })

  it('includes endpoints', () => {
    const hit = segmentIntersection(
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: -5 },
      { x: 10, y: 5 },
    )
    expect(hit?.t).toBeCloseTo(1)
  })

  it('returns null for disjoint, parallel and collinear segments', () => {
    expect(
      segmentIntersection({ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 5, y: -1 }, { x: 5, y: 1 }),
    ).toBeNull()
    expect(
      segmentIntersection({ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 0, y: 1 }, { x: 10, y: 1 }),
    ).toBeNull()
    expect(
      segmentIntersection({ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 5, y: 0 }, { x: 15, y: 0 }),
    ).toBeNull()
  })
})

describe('closest point and distance', () => {
  it('projects inside the segment and clamps outside it', () => {
    expect(closestPointOnSegment({ x: 5, y: 5 }, { x: 0, y: 0 }, { x: 10, y: 0 })).toEqual({
      x: 5,
      y: 0,
    })
    expect(closestPointOnSegment({ x: -5, y: 3 }, { x: 0, y: 0 }, { x: 10, y: 0 })).toEqual({
      x: 0,
      y: 0,
    })
    expect(distanceToSegment({ x: 13, y: 4 }, { x: 0, y: 0 }, { x: 10, y: 0 })).toBeCloseTo(5)
  })

  it('handles a zero-length segment', () => {
    expect(distanceToSegment({ x: 3, y: 4 }, { x: 0, y: 0 }, { x: 0, y: 0 })).toBeCloseTo(5)
  })
})

describe('wallSegments', () => {
  it('expands a polyline and skips duplicate points', () => {
    const segments = wallSegments(
      wall([
        [0, 0],
        [10, 0],
        [10, 0],
        [10, 10],
      ]),
    )
    expect(segments).toHaveLength(2)
    expect(segments[1]).toEqual({ a: { x: 10, y: 0 }, b: { x: 10, y: 10 } })
  })
})

describe('wall state', () => {
  it('lets open doors and windows through, never open plain walls', () => {
    expect(
      wallBlocksMovement(
        wall(
          [
            [0, 0],
            [1, 1],
          ],
          { kind: 'door', open: true },
        ),
      ),
    ).toBe(false)
    expect(
      wallBlocksLight(
        wall(
          [
            [0, 0],
            [1, 1],
          ],
          { kind: 'door', open: true },
        ),
      ),
    ).toBe(false)
    expect(
      wallBlocksMovement(
        wall(
          [
            [0, 0],
            [1, 1],
          ],
          { kind: 'door' },
        ),
      ),
    ).toBe(true)
    expect(
      wallBlocksMovement(
        wall(
          [
            [0, 0],
            [1, 1],
          ],
          { open: true },
        ),
      ),
    ).toBe(true)
    expect(
      wallBlocksMovement(
        wall(
          [
            [0, 0],
            [1, 1],
          ],
          { blocksMove: false },
        ),
      ),
    ).toBe(false)
  })
})

describe('firstBlockingWall', () => {
  const corridor = [
    wall([
      [100, 0],
      [100, 100],
    ]),
    wall(
      [
        [200, 0],
        [200, 100],
      ],
      { kind: 'door' },
    ),
  ]

  it('returns the nearest wall along the path', () => {
    expect(firstBlockingWall({ x: 50, y: 50 }, { x: 250, y: 50 }, corridor)).toBe(corridor[0])
    expect(firstBlockingWall({ x: 150, y: 50 }, { x: 250, y: 50 }, corridor)).toBe(corridor[1])
  })

  it('ignores moves that stay on one side or start on the wall', () => {
    expect(firstBlockingWall({ x: 10, y: 50 }, { x: 90, y: 50 }, corridor)).toBeNull()
    expect(firstBlockingWall({ x: 100, y: 50 }, { x: 150, y: 50 }, corridor)).toBeNull()
  })

  it('blocks a move through the shared vertex of two strokes', () => {
    const corner = [
      wall([
        [0, 100],
        [100, 100],
      ]),
      wall([
        [100, 100],
        [100, 200],
      ]),
    ]
    expect(firstBlockingWall({ x: 50, y: 150 }, { x: 150, y: 50 }, corner)).not.toBeNull()
  })

  it('lets a move through an open door', () => {
    const open = [{ ...corridor[1]!, open: true }]
    expect(firstBlockingWall({ x: 150, y: 50 }, { x: 250, y: 50 }, open)).toBeNull()
  })
})

describe('polyline edits', () => {
  const points: [number, number][] = [
    [0, 0],
    [10, 0],
    [10, 10],
  ]

  it('removes vertices but keeps at least two', () => {
    expect(removeVertex(points, 1)).toEqual([
      [0, 0],
      [10, 10],
    ])
    expect(
      removeVertex(
        [
          [0, 0],
          [1, 1],
        ],
        0,
      ),
    ).toBeNull()
  })

  it('inserts a vertex after the given index', () => {
    expect(insertVertex(points, 0, { x: 5, y: 0 })).toEqual([
      [0, 0],
      [5, 0],
      [10, 0],
      [10, 10],
    ])
  })

  it('splits at interior vertices only', () => {
    expect(splitPolyline(points, 1)).toEqual([
      [
        [0, 0],
        [10, 0],
      ],
      [
        [10, 0],
        [10, 10],
      ],
    ])
    expect(splitPolyline(points, 0)).toBeNull()
    expect(splitPolyline(points, 2)).toBeNull()
  })
})
