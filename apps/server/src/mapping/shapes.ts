import { circleSegments, circleTolerance, type DrawShape } from '@vtt/shared'
import { sweepCircle, type Pair, type Ring } from './boolean'

export function rectRing(x: number, y: number, w: number, h: number): Ring {
  return [
    [x, y],
    [x + w, y],
    [x + w, y + h],
    [x, y + h],
  ]
}

export function circleRing(x: number, y: number, radius: number): Ring {
  const count = circleSegments(radius)
  return Array.from({ length: count }, (_, index): Pair => {
    const angle = (index / count) * Math.PI * 2
    return [x + Math.cos(angle) * radius, y + Math.sin(angle) * radius]
  })
}

/** The polygons a stroke covers (more than one when a brush loops around). */
export function shapeRings(shape: DrawShape): Ring[] {
  if (shape.type === 'rect') return [rectRing(shape.x, shape.y, shape.w, shape.h)]
  const first = shape.points[0]!
  // A path that never leaves its first point is a stamp, not a sweep.
  if (shape.points.every(([x, y]) => Math.hypot(x - first[0], y - first[1]) < 0.01)) {
    return [circleRing(first[0], first[1], shape.radius)]
  }
  return sweepCircle(shape.points, shape.radius, circleTolerance(shape.radius))
}
