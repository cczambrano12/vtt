import { describe, expect, it } from 'vitest'
import {
  brushShape,
  cellRect,
  circleSegments,
  circleTolerance,
  DrawShape,
  freeRect,
  MAX_BRUSH_POINTS,
  simplifyPath,
} from './draw'
import type { GridSpec } from './grid'

const grid: GridSpec = { type: 'square', size: 100, offsetX: 0, offsetY: 0 }

describe('cellRect', () => {
  it('covers one cell on a click', () => {
    expect(cellRect({ x: 250, y: 130 }, { x: 250, y: 130 }, grid)).toEqual({
      type: 'rect',
      x: 200,
      y: 100,
      w: 100,
      h: 100,
    })
  })

  it('covers every cell the drag touches, whichever way it goes', () => {
    const expected = { type: 'rect', x: 100, y: 0, w: 300, h: 200 }
    expect(cellRect({ x: 150, y: 50 }, { x: 310, y: 150 }, grid)).toEqual(expected)
    expect(cellRect({ x: 310, y: 150 }, { x: 150, y: 50 }, grid)).toEqual(expected)
    expect(cellRect({ x: 150, y: 150 }, { x: 310, y: 50 }, grid)).toEqual(expected)
  })

  it('follows the grid offset, left of and above it too', () => {
    const shifted = { ...grid, offsetX: 30, offsetY: -20 }
    expect(cellRect({ x: 10, y: 10 }, { x: 40, y: 10 }, shifted)).toEqual({
      type: 'rect',
      x: -70,
      y: -20,
      w: 200,
      h: 100,
    })
  })

  it('gives neighbours exactly the same shared edge on awkward cell sizes', () => {
    for (const size of [33.335, 70.005, 41.666666, 99.999]) {
      const awkward = { ...grid, size, offsetX: 0.335 }
      const at = (col: number) => ({ x: awkward.offsetX + (col + 0.5) * size, y: 1 })
      for (let col = 0; col < 60; col++) {
        const left = cellRect(at(0), at(col), awkward)
        const right = cellRect(at(col + 1), at(col + 3), awkward)
        expect(Math.round((left.x + left.w) * 100)).toBe(Math.round(right.x * 100))
      }
    }
  })
})

describe('freeRect', () => {
  it('orders its corners and refuses an empty one', () => {
    expect(freeRect({ x: 9, y: 2 }, { x: 4, y: 8 })).toEqual({
      type: 'rect',
      x: 4,
      y: 2,
      w: 5,
      h: 6,
    })
    expect(freeRect({ x: 9, y: 2 }, { x: 9, y: 8 })).toBeNull()
  })
})

describe('circles', () => {
  it('uses more vertices for bigger circles, within limits', () => {
    expect(circleSegments(100)).toBe(32)
    expect(circleSegments(1)).toBe(16)
    expect(circleSegments(10_000)).toBe(64)
    for (let radius = 5; radius < 1000; radius += 5) expect(circleSegments(radius) % 4).toBe(0)
  })

  it('stays within tolerance wherever the vertex limit allows', () => {
    for (let radius = 30; radius <= 1000; radius += 10) {
      const sagitta = radius * (1 - Math.cos(Math.PI / circleSegments(radius)))
      expect(sagitta).toBeLessThanOrEqual(circleTolerance(radius) + 1e-9)
    }
  })
})

describe('brush paths', () => {
  it('drops points on a straight line and keeps bends', () => {
    const path = [0, 10, 20, 30].map((x) => ({ x, y: 0 })).concat({ x: 30, y: 40 })
    expect(simplifyPath(path, 1)).toEqual([
      { x: 0, y: 0 },
      { x: 30, y: 0 },
      { x: 30, y: 40 },
    ])
  })

  it('never strays further than the tolerance', () => {
    const path = Array.from({ length: 400 }, (_, i) => ({ x: i, y: 40 * Math.sin(i / 20) }))
    const simple = simplifyPath(path, 2)
    expect(simple.length).toBeLessThan(60)
    for (const point of path) {
      const nearest = Math.min(
        ...simple.slice(1).map((b, i) => {
          const a = simple[i]!
          const t = Math.max(
            0,
            Math.min(
              1,
              ((point.x - a.x) * (b.x - a.x) + (point.y - a.y) * (b.y - a.y)) /
                ((b.x - a.x) ** 2 + (b.y - a.y) ** 2),
            ),
          )
          return Math.hypot(point.x - a.x - (b.x - a.x) * t, point.y - a.y - (b.y - a.y) * t)
        }),
      )
      expect(nearest).toBeLessThanOrEqual(2 + 1e-9)
    }
  })

  it('always fits the protocol limit', () => {
    const scribble = Array.from({ length: 6000 }, (_, i) => ({
      x: (i * 7919) % 3000,
      y: (i * 6101) % 2000,
    }))
    const shape = brushShape(scribble, 20)
    expect(shape.points.length).toBeLessThanOrEqual(MAX_BRUSH_POINTS)
    expect(DrawShape.safeParse(shape).success).toBe(true)
  })

  it('rejects nonsense shapes', () => {
    expect(DrawShape.safeParse({ type: 'rect', x: 0, y: 0, w: 0, h: 5 }).success).toBe(false)
    expect(DrawShape.safeParse({ type: 'brush', points: [], radius: 5 }).success).toBe(false)
    expect(DrawShape.safeParse({ type: 'brush', points: [[0, NaN]], radius: 5 }).success).toBe(
      false,
    )
  })
})
