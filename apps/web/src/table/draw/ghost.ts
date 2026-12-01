import type { Graphics } from 'pixi.js'
import { worldToScreen, type Camera } from '../../canvas/coords'
import type { Ghost } from './editor'

/** Carving opens light floor; filling puts dark rock back. */
const COLOR = { carve: 0x8fd18b, fill: 0xe07a5f } as const
const FILL_ALPHA = { hover: 0.1, drawing: 0.28, pending: 0.22 } as const

/** Strokes that are not on the map yet, in screen space above the lighting. */
export function drawGhosts(g: Graphics, ghosts: readonly Ghost[], camera: Camera): void {
  for (const { mode, shape, state } of ghosts) {
    if (shape.type !== 'rect') continue
    const at = worldToScreen({ x: shape.x, y: shape.y }, camera)
    g.rect(at.x, at.y, shape.w * camera.scale, shape.h * camera.scale)
      .fill({ color: COLOR[mode], alpha: FILL_ALPHA[state] })
      .stroke({ width: 1.5, color: COLOR[mode], alpha: state === 'hover' ? 0.6 : 0.95 })
  }
}
