import { describe, expect, it } from 'vitest'
import {
  clampCamera,
  fitCamera,
  screenToWorld,
  worldToScreen,
  zoomAt,
  MAX_SCALE,
  MIN_SCALE,
} from '../src/canvas/coords'

describe('camera helpers', () => {
  it('round-trips between screen and world coordinates', () => {
    const camera = { x: 120, y: -40, scale: 0.75 }
    const world = screenToWorld({ x: 400, y: 300 }, camera)
    const screen = worldToScreen(world, camera)
    expect(screen.x).toBeCloseTo(400)
    expect(screen.y).toBeCloseTo(300)
  })

  it('keeps the point under the cursor fixed while zooming', () => {
    const camera = { x: 10, y: 20, scale: 1 }
    const cursor = { x: 500, y: 250 }
    const before = screenToWorld(cursor, camera)
    const zoomed = zoomAt(camera, cursor, 2)
    const after = screenToWorld(cursor, zoomed)
    expect(after.x).toBeCloseTo(before.x)
    expect(after.y).toBeCloseTo(before.y)
    expect(zoomed.scale).toBe(2)
  })

  it('clamps zoom to the supported range', () => {
    const camera = { x: 0, y: 0, scale: 1 }
    expect(zoomAt(camera, { x: 0, y: 0 }, 100).scale).toBe(MAX_SCALE)
    expect(zoomAt(camera, { x: 0, y: 0 }, 0.0001).scale).toBe(MIN_SCALE)
  })

  it('fits a 6000 px map inside an iPad stage', () => {
    const camera = fitCamera(1024, 640, 6000, 6000)
    expect(camera.scale).toBeGreaterThan(0)
    expect(6000 * camera.scale).toBeLessThanOrEqual(640)
    expect(camera.scale).toBeGreaterThanOrEqual(MIN_SCALE)
  })

  it('centres a map that is smaller than the viewport', () => {
    const camera = clampCamera({ x: 999, y: -400, scale: 1 }, 1000, 800, 400, 300)
    expect(camera.x).toBe(300)
    expect(camera.y).toBe(250)
  })

  it('keeps a margin of a panned map on screen', () => {
    const camera = clampCamera({ x: 50_000, y: -50_000, scale: 1 }, 1000, 800, 3000, 2000, 80)
    expect(camera.x).toBe(80)
    expect(camera.y).toBe(800 - 2000 - 80)
  })
})
