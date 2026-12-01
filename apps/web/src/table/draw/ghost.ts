import { AlphaFilter, Container, Graphics } from 'pixi.js'
import { worldToScreen, type Camera } from '../../canvas/coords'
import type { Ghost } from './editor'

/** Carving opens light floor; filling puts dark rock back. */
const COLOR = { carve: 0x8fd18b, fill: 0xe07a5f } as const
const FILL_ALPHA = { hover: 0.1, drawing: 0.28, pending: 0.22 } as const

/** Strokes that are not on the map yet, in screen space above the lighting. */
export class GhostLayer {
  readonly container = new Container()
  private readonly shapes = new Graphics()
  /**
   * A swept brush crosses itself, and every crossing would show twice as
   * strong: it is painted opaque and made see-through as a whole.
   */
  private readonly sweeps = new Graphics()

  constructor() {
    this.sweeps.filters = [new AlphaFilter({ alpha: FILL_ALPHA.drawing })]
    this.container.addChild(this.sweeps, this.shapes)
  }

  draw(ghosts: readonly Ghost[], camera: Camera): void {
    this.shapes.clear()
    this.sweeps.clear()
    let swept = false
    for (const { mode, shape, state } of ghosts) {
      const color = COLOR[mode]
      if (shape.type === 'brush' && shape.points.length > 1) {
        swept = true
        shape.points.forEach(([x, y], index) => {
          const at = worldToScreen({ x, y }, camera)
          if (index === 0) this.sweeps.moveTo(at.x, at.y)
          else this.sweeps.lineTo(at.x, at.y)
        })
        this.sweeps.stroke({
          width: shape.radius * 2 * camera.scale,
          color,
          cap: 'round',
          join: 'round',
        })
        continue
      }
      if (shape.type === 'rect') {
        const at = worldToScreen({ x: shape.x, y: shape.y }, camera)
        this.shapes.rect(at.x, at.y, shape.w * camera.scale, shape.h * camera.scale)
      } else {
        const [x, y] = shape.points[0]!
        const at = worldToScreen({ x, y }, camera)
        this.shapes.circle(at.x, at.y, shape.radius * camera.scale)
      }
      this.shapes
        .fill({ color, alpha: FILL_ALPHA[state] })
        .stroke({ width: 1.5, color, alpha: state === 'hover' ? 0.6 : 0.95 })
    }
    // The filter costs an extra pass; only pay for it while a sweep is shown.
    this.sweeps.visible = swept
  }
}
