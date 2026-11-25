import { hexCenter, hexCorners, HEX_WIDTH, type GridSpec, type Scene } from '@vtt/shared'
import { Graphics } from 'pixi.js'

export function gridSpecOf(scene: Scene | null): GridSpec {
  return {
    type: scene?.gridType ?? 'none',
    size: scene?.gridSize ?? 100,
    offsetX: scene?.offsetX ?? 0,
    offsetY: scene?.offsetY ?? 0,
  }
}

/** Rounds a camera scale to a power of two, so caches survive small zooms. */
export const zoomBucket = (scale: number): number =>
  Math.pow(2, Math.round(Math.log2(Math.max(scale, 0.001))))

/**
 * The grid is static world geometry: build it once per calibration and let
 * Pixi cull off-screen geometry. Redrawing every line in screen space on each
 * pan frame is what makes a hex map drop frames on a tablet, so the cache only
 * invalidates when the grid, scene size or a zoom bucket changes.
 */
export class GridLayer {
  readonly graphics = new Graphics()
  visible = true
  private signature = ''

  update(scene: Scene | null, scale: number): void {
    const spec = gridSpecOf(scene)
    const signature = [
      scene?.id ?? '',
      scene?.width ?? 0,
      scene?.height ?? 0,
      spec.type,
      scene?.gridSize ?? 0,
      spec.offsetX,
      spec.offsetY,
      this.visible ? 1 : 0,
      zoomBucket(scale),
    ].join('|')
    if (signature === this.signature) return
    this.signature = signature

    const grid = this.graphics
    grid.clear()
    if (!this.visible || !scene || spec.type === 'none') return

    if (spec.type === 'hex') {
      this.drawHex(scene.width, scene.height, spec, scale)
      return
    }

    const spacing = spec.size * scale
    const lineWidth = 1 / scale

    if (spacing >= 5) {
      const firstCol = Math.ceil((0 - spec.offsetX) / spec.size)
      const lastCol = Math.floor((scene.width - spec.offsetX) / spec.size)
      for (let col = firstCol; col <= lastCol; col++) {
        const x = spec.offsetX + col * spec.size
        grid.moveTo(x, 0).lineTo(x, scene.height)
      }

      const firstRow = Math.ceil((0 - spec.offsetY) / spec.size)
      const lastRow = Math.floor((scene.height - spec.offsetY) / spec.size)
      for (let row = firstRow; row <= lastRow; row++) {
        const y = spec.offsetY + row * spec.size
        grid.moveTo(0, y).lineTo(scene.width, y)
      }
      grid.stroke({ width: lineWidth, color: 0xffffff, alpha: 0.07 })
    }

    // Every fifth line is always drawn, so a zoomed-out map keeps a readable
    // rhythm instead of turning into a grey haze.
    const majorStep = spec.size * 5
    const majorWidth = Math.max(lineWidth, 1.3 / scale)
    const firstMajorX = Math.ceil((0 - spec.offsetX) / majorStep) * majorStep + spec.offsetX
    for (let x = firstMajorX; x <= scene.width; x += majorStep) {
      grid.moveTo(x, 0).lineTo(x, scene.height)
    }
    const firstMajorY = Math.ceil((0 - spec.offsetY) / majorStep) * majorStep + spec.offsetY
    for (let y = firstMajorY; y <= scene.height; y += majorStep) {
      grid.moveTo(0, y).lineTo(scene.width, y)
    }
    grid.stroke({ width: majorWidth, color: 0xffffff, alpha: 0.14 })
  }

  private drawHex(width: number, height: number, spec: GridSpec, scale: number): void {
    const hexWidth = spec.size * HEX_WIDTH
    const rowStep = spec.size * 1.5
    if (hexWidth * scale < 7) return

    const grid = this.graphics
    const rows = Math.ceil((height - spec.offsetY) / rowStep) + 1
    if (rows * (Math.ceil(width / hexWidth) + 2) > 24_000) return
    let drawn = 0

    for (let row = -1; row <= rows; row++) {
      const rowOffset = (row / 2) * hexWidth
      const startCol = Math.floor((0 - spec.offsetX - rowOffset) / hexWidth) - 1
      const endCol = Math.ceil((width - spec.offsetX - rowOffset) / hexWidth) + 1
      for (let col = startCol; col <= endCol; col++) {
        const center = hexCenter(col, row, spec)
        if (center.x < -hexWidth || center.x > width + hexWidth) continue
        if (center.y < -spec.size || center.y > height + spec.size) continue
        const corners = hexCorners(center, spec.size)
        const first = corners[0]
        if (!first) continue
        grid.moveTo(first.x, first.y)
        for (let index = 1; index < corners.length; index++) {
          const point = corners[index]
          if (point) grid.lineTo(point.x, point.y)
        }
        grid.closePath()
        drawn += 1
      }
    }

    if (drawn > 0) {
      grid.stroke({ width: Math.max(1 / scale, 0.6 / scale), color: 0xffffff, alpha: 0.11 })
    }
  }
}
