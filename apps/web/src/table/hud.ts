import { wallSegments, type Light, type Point, type RangeBand, type Wall } from '@vtt/shared'
import { Container, Graphics, Text } from 'pixi.js'
import type { Ghost } from './draw/editor'
import { GhostLayer } from './draw/ghost'
import { worldToScreen, type Camera, type Vec2 } from '../canvas/coords'
import type { TokenView } from './layers/tokens'
import { SECRET_DOOR_COLOR, WALL_STYLE } from './layers/walls'
import { tokenRadius } from './token-visuals'
import { HANDLE_PX } from './walls/editor'
import { t } from '../i18n'

/**
 * Screen-space overlay, redrawn every frame: selection rings, name plate,
 * marquee, measure ruler and the wall editor's handles. It only ever draws a
 * few dozen shapes (the debug overlay aside), so redrawing is cheaper than
 * caching.
 */

export type MeasureReadout = {
  from: Vec2
  to: Vec2
  feet: number
  band: RangeBand
}

export type HudWallState = {
  /** The wall tool is active (GM). */
  editing: boolean
  draft: Point[] | null
  hover: Point | null
  selected: Wall | null
  /** Door toggle handles, GM only. */
  doors: Wall[]
  hoveredDoorId: string | null
  /** `?debug=1` or the panel switch: every segment, endpoint and normal. */
  debugWalls: Wall[] | null
  handleScale: number
}

export type HudLightState = {
  /** The light tool is active (GM): draw a handle per static light. */
  editing: boolean
  items: Light[]
  selectedId: string | null
  handleScale: number
}

export type HudFrame = {
  camera: Camera
  /** Draw tool: strokes that are not on the map yet. */
  strokes: Ghost[]
  width: number
  height: number
  marquee: { from: Vec2; to: Vec2 } | null
  selection: TokenView[]
  /** Whose turn it is in combat. */
  turn: TokenView | null
  label: TokenView | null
  measure: { from: Vec2; to: Vec2; readout: MeasureReadout | null; cellSize: number } | null
  walls: HudWallState
  lights: HudLightState
}

const BAND_COLOR: Record<RangeBand, string> = {
  close: '#79e3a2',
  near: '#e6c65a',
  far: '#e89a5a',
  out: '#e05252',
}

const GOLD = 0xc9a227
const PALE = 0xf0e2a8
/** Screen pixels from a door's midpoint that count as a tap on its handle. */
export const DOOR_HANDLE_PX = 14

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))
const midpoint = (a: Vec2, b: Vec2): Vec2 => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 })

/** Midpoint of a door's closed position, where its toggle handle sits. */
export function doorHandlePoint(wall: Wall): Point | null {
  const first = wall.points[0]
  const last = wall.points[wall.points.length - 1]
  if (!first || !last) return null
  return { x: (first[0] + last[0]) / 2, y: (first[1] + last[1]) / 2 }
}

export class Hud {
  readonly container = new Container()
  private readonly ghosts = new GhostLayer()
  private readonly g = new Graphics()
  private readonly labelBg = new Graphics()
  private readonly labelText: Text
  private readonly measureBg = new Graphics()
  private readonly measureText: Text

  constructor() {
    const font = 'ui-sans-serif, system-ui, sans-serif'
    this.labelText = new Text({
      text: '',
      style: { fontFamily: font, fontSize: 12, fill: '#f0f0f7', fontWeight: '600' },
    })
    this.measureText = new Text({
      text: '',
      style: { fontFamily: font, fontSize: 12, fill: '#f0f0f7', fontWeight: '700' },
    })
    this.labelText.anchor.set(0.5, 0)
    this.measureText.anchor.set(0.5, 0.5)
    this.container.addChild(
      this.ghosts.container,
      this.g,
      this.labelBg,
      this.labelText,
      this.measureBg,
      this.measureText,
    )
  }

  draw(frame: HudFrame): void {
    const g = this.g
    g.clear()
    this.labelBg.clear()
    this.labelText.visible = false
    this.measureBg.clear()
    this.measureText.visible = false

    this.ghosts.draw(frame.strokes, frame.camera)
    this.drawWalls(frame)
    this.drawLights(frame)

    if (frame.marquee) {
      const a = worldToScreen(frame.marquee.from, frame.camera)
      const b = worldToScreen(frame.marquee.to, frame.camera)
      g.rect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(a.x - b.x), Math.abs(a.y - b.y))
        .fill({ color: GOLD, alpha: 0.1 })
        .stroke({ width: 1, color: GOLD, alpha: 0.8 })
    }

    if (frame.turn) {
      const view = frame.turn
      const point = worldToScreen({ x: view.root.x, y: view.root.y }, frame.camera)
      const radius = tokenRadius(view.token) * frame.camera.scale + 9
      g.circle(point.x, point.y, radius).stroke({ width: 3, color: 0x8ab4f8, alpha: 0.95 })
      g.circle(point.x, point.y, radius + 5).stroke({ width: 1.5, color: 0x8ab4f8, alpha: 0.45 })
    }

    for (const view of frame.selection) {
      const point = worldToScreen({ x: view.root.x, y: view.root.y }, frame.camera)
      const radius = tokenRadius(view.token) * frame.camera.scale + 4
      g.circle(point.x, point.y, radius).stroke({ width: 2.5, color: GOLD, alpha: 0.95 })
    }

    if (frame.label) this.drawLabel(frame, frame.label)
    if (frame.measure) this.drawMeasure(frame, frame.measure)
  }

  private drawLabel(frame: HudFrame, view: TokenView): void {
    const point = worldToScreen({ x: view.root.x, y: view.root.y }, frame.camera)
    const radius = tokenRadius(view.token) * frame.camera.scale
    this.labelText.text = `${view.token.name}${view.token.locked ? ' · locked' : ''}`
    const width = this.labelText.width + 14
    const height = 20
    const x = clamp(point.x, width / 2 + 4, frame.width - width / 2 - 4)
    const y = Math.min(frame.height - height - 4, point.y + radius + 8)
    this.labelBg
      .roundRect(x - width / 2, y, width, height, 5)
      .fill({ color: 0x06060a, alpha: 0.82 })
      .stroke({ width: 1, color: 0x33334a, alpha: 0.9 })
    this.labelText.position.set(x, y + 4)
    this.labelText.visible = true
  }

  private drawMeasure(frame: HudFrame, measure: NonNullable<HudFrame['measure']>): void {
    const g = this.g
    const scale = frame.camera.scale
    const a = worldToScreen(measure.from, frame.camera)
    const b = worldToScreen(measure.to, frame.camera)

    // Shadowdark bands, drawn as faint rings around the origin.
    for (const [feet, alpha] of [
      [5, 0.22],
      [30, 0.14],
      [60, 0.1],
    ] as const) {
      const radius = (feet / 5) * measure.cellSize * scale
      if (radius > 8) g.circle(a.x, a.y, radius).stroke({ width: 1, color: GOLD, alpha })
    }

    // Dashed line in screen space so the pattern stays constant while zooming.
    this.dashed(a, b)
    g.stroke({ width: 2, color: PALE, alpha: 0.95 })
    g.circle(a.x, a.y, 4).fill({ color: PALE })
    g.circle(b.x, b.y, 4).fill({ color: PALE })

    const readout = measure.readout
    if (!readout) return
    this.measureText.text = `${t('common.ft', { n: readout.feet })} · ${t(`band.${readout.band}`)}`
    this.measureText.style.fill = BAND_COLOR[readout.band]
    const mid = midpoint(a, b)
    const width = this.measureText.width + 16
    const height = 22
    const x = clamp(mid.x, width / 2 + 4, frame.width - width / 2 - 4)
    const y = clamp(mid.y - 18, 4, frame.height - height - 4)
    this.measureBg
      .roundRect(x - width / 2, y, width, height, 5)
      .fill({ color: 0x06060a, alpha: 0.86 })
      .stroke({ width: 1, color: 0x33334a, alpha: 0.9 })
    this.measureText.position.set(x, y + height / 2)
    this.measureText.visible = true
  }

  private drawWalls(frame: HudFrame): void {
    const g = this.g
    const state = frame.walls
    const camera = frame.camera
    const handle = (HANDLE_PX * state.handleScale) / 2 + 2
    const screen = (point: Point) => worldToScreen(point, camera)

    if (state.debugWalls) {
      for (const wall of state.debugWalls) {
        for (const segment of wallSegments(wall)) {
          const a = screen(segment.a)
          const b = screen(segment.b)
          const span = Math.hypot(b.x - a.x, b.y - a.y)
          if (span < 1) continue
          const mid = midpoint(a, b)
          // Left-hand normal, the side Phase 5 treats as the front of a one-way wall.
          g.moveTo(mid.x, mid.y).lineTo(
            mid.x + ((b.y - a.y) / span) * 10,
            mid.y - ((b.x - a.x) / span) * 10,
          )
          g.circle(a.x, a.y, 2).circle(b.x, b.y, 2)
        }
      }
      g.stroke({ width: 1, color: 0xff5cc8, alpha: 0.9 })
    }

    for (const door of state.doors) {
      const point = doorHandlePoint(door)
      if (!point) continue
      const at = screen(point)
      const hovered = door.id === state.hoveredDoorId
      const size = hovered ? 9 : 7
      g.roundRect(at.x - size, at.y - size, size * 2, size * 2, 3)
        .fill({
          color: door.open ? 0x2a1d08 : door.secret ? SECRET_DOOR_COLOR : WALL_STYLE.door.color,
          alpha: 0.92,
        })
        .stroke({ width: 1.5, color: hovered ? 0xffffff : 0x1a1405, alpha: 0.9 })
    }

    const selected = state.selected
    if (selected) {
      const points = selected.points.map(([x, y]) => screen({ x, y }))
      const first = points[0]
      if (first) {
        g.moveTo(first.x, first.y)
        for (const point of points.slice(1)) g.lineTo(point.x, point.y)
        g.stroke({ width: 3, color: GOLD, alpha: 0.9 })
      }
      for (let index = 1; index < points.length; index++) {
        const mid = midpoint(points[index - 1]!, points[index]!)
        const s = handle * 0.7
        g.rect(mid.x - s, mid.y - s, s * 2, s * 2)
          .fill({ color: 0x06060a, alpha: 0.85 })
          .stroke({ width: 1.5, color: GOLD, alpha: 0.9 })
        g.moveTo(mid.x - s * 0.55, mid.y).lineTo(mid.x + s * 0.55, mid.y)
        g.moveTo(mid.x, mid.y - s * 0.55).lineTo(mid.x, mid.y + s * 0.55)
        g.stroke({ width: 1.5, color: GOLD })
      }
      for (const point of points) {
        g.circle(point.x, point.y, handle).fill({ color: GOLD }).stroke({
          width: 1.5,
          color: 0x06060a,
        })
      }
    }

    if (!state.editing) return

    const draft = state.draft
    if (draft && draft.length > 0) {
      const points = draft.map(screen)
      const first = points[0]!
      g.moveTo(first.x, first.y)
      for (const point of points.slice(1)) g.lineTo(point.x, point.y)
      g.stroke({ width: 3, color: PALE, alpha: 0.95 })
      if (state.hover) {
        this.dashed(points[points.length - 1]!, screen(state.hover))
        g.stroke({ width: 2, color: PALE, alpha: 0.7 })
      }
      for (const point of points) g.circle(point.x, point.y, 4).fill({ color: PALE })
      // The first point grows once closing the loop is possible.
      if (points.length >= 3) g.circle(first.x, first.y, 8).stroke({ width: 2, color: PALE })
    }

    if (state.hover) {
      const at = screen(state.hover)
      g.circle(at.x, at.y, 6).stroke({ width: 2, color: 0xffffff, alpha: 0.9 })
      g.moveTo(at.x - 10, at.y).lineTo(at.x - 4, at.y)
      g.moveTo(at.x + 4, at.y).lineTo(at.x + 10, at.y)
      g.moveTo(at.x, at.y - 10).lineTo(at.x, at.y - 4)
      g.moveTo(at.x, at.y + 4).lineTo(at.x, at.y + 10)
      g.stroke({ width: 1.5, color: 0xffffff, alpha: 0.9 })
    }
  }

  private drawLights(frame: HudFrame): void {
    const state = frame.lights
    if (!state.editing) return
    const g = this.g
    const size = 8 * state.handleScale
    for (const light of state.items) {
      const at = worldToScreen(light, frame.camera)
      const color = Number.parseInt(light.color.slice(1), 16)
      const selected = light.id === state.selectedId
      if (selected) {
        g.circle(at.x, at.y, light.radius * frame.camera.scale).stroke({
          width: 1.5,
          color: GOLD,
          alpha: 0.8,
        })
      }
      // A small sun: disc plus eight rays.
      for (let ray = 0; ray < 8; ray++) {
        const angle = (Math.PI / 4) * ray
        g.moveTo(at.x + Math.cos(angle) * size * 1.25, at.y + Math.sin(angle) * size * 1.25)
        g.lineTo(at.x + Math.cos(angle) * size * 1.8, at.y + Math.sin(angle) * size * 1.8)
      }
      g.stroke({ width: 2, color: selected ? GOLD : 0x06060a, alpha: light.enabled ? 0.95 : 0.4 })
      g.circle(at.x, at.y, size)
        .fill({ color, alpha: light.enabled ? 1 : 0.35 })
        .stroke({ width: 2, color: selected ? GOLD : 0x06060a, alpha: 0.95 })
    }
  }

  private dashed(a: Vec2, b: Vec2): void {
    const length = Math.hypot(b.x - a.x, b.y - a.y)
    if (length <= 0.5) return
    const ux = (b.x - a.x) / length
    const uy = (b.y - a.y) / length
    for (let travelled = 0; travelled < length; travelled += 14) {
      const end = Math.min(length, travelled + 8)
      this.g
        .moveTo(a.x + ux * travelled, a.y + uy * travelled)
        .lineTo(a.x + ux * end, a.y + uy * end)
    }
  }
}
