export type Camera = {
  /** Screen-space position of the world origin, in CSS pixels. */
  x: number
  y: number
  /** Screen pixels per world pixel. */
  scale: number
}

export type Vec2 = { x: number; y: number }

export const MIN_SCALE = 0.02
export const MAX_SCALE = 4

export function screenToWorld(point: Vec2, camera: Camera): Vec2 {
  return {
    x: (point.x - camera.x) / camera.scale,
    y: (point.y - camera.y) / camera.scale,
  }
}

export function worldToScreen(point: Vec2, camera: Camera): Vec2 {
  return {
    x: point.x * camera.scale + camera.x,
    y: point.y * camera.scale + camera.y,
  }
}

/** Zoom keeping the world point under the cursor fixed. */
export function zoomAt(camera: Camera, screenPoint: Vec2, factor: number): Camera {
  const before = screenToWorld(screenPoint, camera)
  const scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, camera.scale * factor))
  return {
    scale,
    x: screenPoint.x - before.x * scale,
    y: screenPoint.y - before.y * scale,
  }
}

/**
 * Keeps the map from being panned completely out of view. When the world fits,
 * it is centred; otherwise a margin of the map always stays on screen.
 */
export function clampCamera(
  camera: Camera,
  viewWidth: number,
  viewHeight: number,
  worldWidth: number,
  worldHeight: number,
  margin = 80,
): Camera {
  const spanX = worldWidth * camera.scale
  const spanY = worldHeight * camera.scale
  const minX = viewWidth - spanX - margin
  const minY = viewHeight - spanY - margin

  return {
    scale: camera.scale,
    x:
      spanX + margin * 2 <= viewWidth
        ? (viewWidth - spanX) / 2
        : Math.min(margin, Math.max(minX, camera.x)),
    y:
      spanY + margin * 2 <= viewHeight
        ? (viewHeight - spanY) / 2
        : Math.min(margin, Math.max(minY, camera.y)),
  }
}

export function fitCamera(
  viewWidth: number,
  viewHeight: number,
  worldWidth: number,
  worldHeight: number,
  padding = 48,
): Camera {
  if (viewWidth <= 0 || viewHeight <= 0) return { x: 0, y: 0, scale: 1 }
  const scale = Math.min(
    (viewWidth - padding * 2) / worldWidth,
    (viewHeight - padding * 2) / worldHeight,
  )
  const clamped = Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale))
  return {
    scale: clamped,
    x: (viewWidth - worldWidth * clamped) / 2,
    y: (viewHeight - worldHeight * clamped) / 2,
  }
}
