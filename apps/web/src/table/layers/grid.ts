import {
  hexCenter,
  hexCorners,
  HEX_WIDTH,
  type GridSpec,
  type Point,
  type Scene,
} from '@vtt/shared'
import { Graphics } from 'pixi.js'

export function gridSpecOf(scene: Scene | null): GridSpec {
  return {
    type: scene?.gridType ?? 'none',
    size: scene?.gridSize ?? 100,
    offsetX: scene?.offsetX ?? 0,
    offsetY: scene?.offsetY ?? 0,
    orientation: scene?.hexOrientation ?? 'pointy',
  }
}

/** Draft calibration values the GM is editing, shown before they are applied. */
export type GridPreview = GridSpec & { width: number; height: number }

/** Rounds a camera scale to a power of two, so caches survive small zooms. */
export const zoomBucket = (scale: number): number =>
  Math.pow(2, Math.round(Math.log2(Math.max(scale, 0.001))))

type Style = {
  /** Skip the fine lines below this on-screen spacing (px). */
  minSpacing: number
  minor: { color: number; alpha: number; width: number }
  major: { color: number; alpha: number; width: number }
}

const PLAY: Style = {
  minSpacing: 5,
  minor: { color: 0xffffff, alpha: 0.07, width: 1 },
  major: { color: 0xffffff, alpha: 0.14, width: 1.3 },
}

// On the black of a drawn map (GM only) the same lines would all but vanish.
const ROCK: Style = {
  minSpacing: 5,
  minor: { color: 0xffffff, alpha: 0.13, width: 1 },
  major: { color: 0xffffff, alpha: 0.24, width: 1.3 },
}

// Calibration: cyan reads on parchment, stone and black alike; drawn above the
// darkness so a dark scene can be calibrated too.
const CALIBRATE: Style = {
  minSpacing: 3,
  minor: { color: 0x7fe7ff, alpha: 0.5, width: 1 },
  major: { color: 0x7fe7ff, alpha: 0.8, width: 1.6 },
}
const ANCHOR = 0xe6c65a

/**
 * The grid is static world geometry: build it once per calibration and let
 * Pixi cull off-screen geometry. Redrawing every line in screen space on each
 * pan frame is what makes a hex map drop frames on a tablet, so the cache only
 * invalidates when the grid, scene size or a zoom bucket changes.
 *
 * While the GM calibrates, the saved grid is hidden and the draft is drawn on
 * `calibration`, which the stage keeps above the lighting overlay.
 */
export class GridLayer {
  readonly graphics = new Graphics()
  readonly calibration = new Graphics()
  visible = true
  private preview: GridPreview | null = null
  private signature = ''

  setPreview(preview: GridPreview | null): void {
    this.preview = preview
  }

  update(scene: Scene | null, scale: number): void {
    const spec = gridSpecOf(scene)
    const preview = this.preview
    const signature = [
      scene?.id ?? '',
      scene?.mapKind ?? '',
      scene?.width ?? 0,
      scene?.height ?? 0,
      spec.type,
      spec.orientation,
      scene?.gridSize ?? 0,
      spec.offsetX,
      spec.offsetY,
      this.visible ? 1 : 0,
      zoomBucket(scale),
      preview ? JSON.stringify(preview) : '',
    ].join('|')
    if (signature === this.signature) return
    this.signature = signature

    this.graphics.clear()
    this.calibration.clear()

    if (preview) {
      drawGrid(this.calibration, preview, preview.width, preview.height, scale, CALIBRATE)
      drawAnchor(this.calibration, preview, preview.width, preview.height, scale)
      return
    }
    if (!this.visible || !scene) return
    const style = scene.mapKind === 'drawn' ? ROCK : PLAY
    drawGrid(this.graphics, spec, scene.width, scene.height, scale, style)
  }
}

function drawGrid(
  g: Graphics,
  spec: GridSpec,
  width: number,
  height: number,
  scale: number,
  style: Style,
): void {
  if (spec.type === 'none' || !(spec.size > 0) || !(width > 0) || !(height > 0)) return
  if (spec.type === 'hex') {
    drawHex(g, spec, width, height, scale, style)
    return
  }

  if (spec.size * scale >= style.minSpacing) {
    const firstCol = Math.ceil((0 - spec.offsetX) / spec.size)
    const lastCol = Math.floor((width - spec.offsetX) / spec.size)
    for (let col = firstCol; col <= lastCol; col++) {
      const x = spec.offsetX + col * spec.size
      g.moveTo(x, 0).lineTo(x, height)
    }
    const firstRow = Math.ceil((0 - spec.offsetY) / spec.size)
    const lastRow = Math.floor((height - spec.offsetY) / spec.size)
    for (let row = firstRow; row <= lastRow; row++) {
      const y = spec.offsetY + row * spec.size
      g.moveTo(0, y).lineTo(width, y)
    }
    g.stroke({
      width: style.minor.width / scale,
      color: style.minor.color,
      alpha: style.minor.alpha,
    })
  }

  // Every fifth line is always drawn, so a zoomed-out map keeps a readable
  // rhythm instead of turning into a grey haze.
  const majorStep = spec.size * 5
  const firstMajorX = Math.ceil((0 - spec.offsetX) / majorStep) * majorStep + spec.offsetX
  for (let x = firstMajorX; x <= width; x += majorStep) g.moveTo(x, 0).lineTo(x, height)
  const firstMajorY = Math.ceil((0 - spec.offsetY) / majorStep) * majorStep + spec.offsetY
  for (let y = firstMajorY; y <= height; y += majorStep) g.moveTo(0, y).lineTo(width, y)
  g.stroke({
    width: Math.max(style.minor.width, style.major.width) / scale,
    color: style.major.color,
    alpha: style.major.alpha,
  })
}

function drawHex(
  g: Graphics,
  spec: GridSpec,
  width: number,
  height: number,
  scale: number,
  style: Style,
): void {
  // Flat-top is pointy-top mirrored across the diagonal: walk the rows in
  // that mirrored space, then swap x and y back when drawing.
  const flat = spec.orientation === 'flat'
  const [w, h] = flat ? [height, width] : [width, height]
  const local: GridSpec = flat
    ? { ...spec, offsetX: spec.offsetY, offsetY: spec.offsetX, orientation: 'pointy' }
    : spec
  const out = flat ? (p: Point) => ({ x: p.y, y: p.x }) : (p: Point) => p

  const hexWidth = spec.size * HEX_WIDTH
  const rowStep = spec.size * 1.5
  if (hexWidth * scale < style.minSpacing + 2) return

  const rows = Math.ceil((h - local.offsetY) / rowStep) + 1
  if (rows * (Math.ceil(w / hexWidth) + 2) > 24_000) return
  let drawn = 0

  for (let row = -1; row <= rows; row++) {
    const rowOffset = (row / 2) * hexWidth
    const startCol = Math.floor((0 - local.offsetX - rowOffset) / hexWidth) - 1
    const endCol = Math.ceil((w - local.offsetX - rowOffset) / hexWidth) + 1
    for (let col = startCol; col <= endCol; col++) {
      const center = hexCenter(col, row, local)
      if (center.x < -hexWidth || center.x > w + hexWidth) continue
      if (center.y < -spec.size || center.y > h + spec.size) continue
      const corners = hexCorners(center, spec.size).map(out)
      const first = corners[0]
      if (!first) continue
      g.moveTo(first.x, first.y)
      for (let index = 1; index < corners.length; index++) {
        const point = corners[index]
        if (point) g.lineTo(point.x, point.y)
      }
      g.closePath()
      drawn += 1
    }
  }

  if (drawn > 0) {
    const line = style === PLAY ? { ...style.minor, alpha: 0.11 } : style.minor
    g.stroke({ width: line.width / scale, color: line.color, alpha: line.alpha })
  }
}

/**
 * Gold reference marks: the scene's edges (World W/H) and the cell at the
 * offset, which is the one to line up with a square or hex on the map.
 */
function drawAnchor(
  g: Graphics,
  spec: GridSpec,
  width: number,
  height: number,
  scale: number,
): void {
  if (!(width > 0) || !(height > 0)) return
  g.rect(0, 0, width, height).stroke({ width: 2 / scale, color: ANCHOR, alpha: 0.8 })
  if (spec.type === 'none' || !(spec.size > 0)) return

  if (spec.type === 'hex') {
    const corners = hexCorners(hexCenter(0, 0, spec), spec.size, spec.orientation)
    const first = corners[0]
    if (!first) return
    g.moveTo(first.x, first.y)
    for (const point of corners.slice(1)) g.lineTo(point.x, point.y)
    g.closePath()
  } else {
    g.rect(spec.offsetX, spec.offsetY, spec.size, spec.size)
  }
  g.fill({ color: ANCHOR, alpha: 0.18 })
  g.stroke({ width: 2 / scale, color: ANCHOR, alpha: 0.95 })
}
