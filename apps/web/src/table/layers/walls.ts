import type { Wall } from '@vtt/shared'
import { Container, Graphics } from 'pixi.js'
import { zoomBucket } from './grid'

/** Colour and screen-pixel width per wall kind. */
export const WALL_STYLE: Record<Wall['kind'], { color: number; width: number }> = {
  wall: { color: 0xe8e2cf, width: 4 },
  door: { color: 0xe0a043, width: 6 },
  window: { color: 0x72c6ec, width: 4 },
  oneWay: { color: 0xb894f2, width: 4 },
}

/** Secret doors, which only the GM ever receives as doors. */
export const SECRET_DOOR_COLOR = 0xd46ad8

const OPEN_ANGLE = (80 * Math.PI) / 180
const SWING_MS = 220

type Swing = { from: number; to: number; start: number }

const prefersReducedMotion = (): boolean =>
  typeof window !== 'undefined' &&
  typeof window.matchMedia === 'function' &&
  window.matchMedia('(prefers-reduced-motion: reduce)').matches

/**
 * Walls in world space. Static strokes are one cached Graphics rebuilt only
 * when the walls or the zoom bucket change; doors live in their own Graphics
 * so a swing animation redraws a handful of lines, not two thousand.
 *
 * Players only see doors and windows: drawing every wall would reveal the
 * dungeon's layout before the lighting (Phase 5) hides what they cannot see.
 */
export class WallLayer {
  readonly container = new Container()
  private readonly strokes = new Graphics()
  private readonly doors = new Graphics()
  private walls: Wall[] = []
  private showAll = false
  private signature = ''
  private revision = -1
  private bucket = 1
  private readonly angles = new Map<string, number>()
  private readonly swings = new Map<string, Swing>()

  constructor() {
    this.container.addChild(this.strokes, this.doors)
  }

  setVisibility(showAll: boolean): void {
    if (this.showAll === showAll) return
    this.showAll = showAll
    this.signature = ''
  }

  /**
   * `revision` changes whenever the wall set does (the editor counts its
   * mutations), so a pan or zoom never rescans two thousand strokes.
   * Returns true when the layer changed and needs a frame.
   */
  update(walls: Iterable<Wall>, revision: number, scale: number, now = performance.now()): boolean {
    const bucket = zoomBucket(scale)
    const signature = `${bucket}|${this.showAll ? 1 : 0}|${revision}`
    if (signature === this.signature) return this.tick(now)
    const wallsChanged = revision !== this.revision
    this.signature = signature
    this.revision = revision
    this.bucket = bucket
    if (wallsChanged) {
      this.walls = [...walls]
      this.startSwings(now)
    }
    this.drawStrokes()
    this.tick(now)
    this.drawDoors()
    return true
  }

  private startSwings(now: number): void {
    const list = this.walls
    const reduced = prefersReducedMotion()

    // Start a swing for every door whose open state changed since last time.
    const seen = new Set<string>()
    for (const wall of list) {
      if (wall.kind !== 'door' && wall.kind !== 'window') continue
      seen.add(wall.id)
      const target = wall.open ? OPEN_ANGLE : 0
      const current = this.angles.get(wall.id)
      if (current === undefined || reduced || wall.kind === 'window') {
        this.angles.set(wall.id, target)
        this.swings.delete(wall.id)
        continue
      }
      const swing = this.swings.get(wall.id)
      if ((swing ? swing.to : current) !== target) {
        this.swings.set(wall.id, { from: current, to: target, start: now })
      }
    }
    for (const id of this.angles.keys()) {
      if (!seen.has(id)) {
        this.angles.delete(id)
        this.swings.delete(id)
      }
    }
  }

  /** Advances door swings; true while any is still moving. */
  tick(now = performance.now()): boolean {
    if (this.swings.size === 0) return false
    for (const [id, swing] of this.swings) {
      const t = Math.min(1, (now - swing.start) / SWING_MS)
      const eased = 1 - Math.pow(1 - t, 3)
      this.angles.set(id, swing.from + (swing.to - swing.from) * eased)
      if (t >= 1) this.swings.delete(id)
    }
    this.drawDoors()
    return true
  }

  get animating(): boolean {
    return this.swings.size > 0
  }

  private drawStrokes(): void {
    const g = this.strokes
    g.clear()
    if (!this.showAll) return
    for (const wall of this.walls) {
      if (wall.kind === 'door' || wall.kind === 'window') continue
      const style = WALL_STYLE[wall.kind]
      this.polyline(g, wall.points)
      g.stroke({
        width: (wall.blocksMove ? style.width : style.width * 0.6) / this.bucket,
        color: style.color,
        alpha: wall.blocksLight ? 0.95 : 0.55,
        cap: 'round',
        join: 'round',
      })
      if (wall.kind === 'oneWay') this.oneWayTicks(g, wall, style.color)
    }
  }

  private drawDoors(): void {
    const g = this.doors
    g.clear()
    for (const wall of this.walls) {
      if (wall.kind !== 'door' && wall.kind !== 'window') continue
      const style = wall.secret
        ? { ...WALL_STYLE.door, color: SECRET_DOOR_COLOR }
        : WALL_STYLE[wall.kind]
      const width = style.width / this.bucket

      if (wall.kind === 'window') {
        this.polyline(g, wall.points)
        g.stroke({ width, color: style.color, alpha: wall.open ? 0.45 : 0.95, cap: 'round' })
        this.polyline(g, wall.points)
        g.stroke({ width: width * 0.35, color: 0x0b1720, alpha: wall.open ? 0.2 : 0.8 })
        continue
      }

      const angle = this.angles.get(wall.id) ?? 0
      const hinge = wall.points[0]
      const latch = wall.points[wall.points.length - 1]
      if (!hinge || !latch) continue

      if (wall.points.length > 2 || angle === 0) {
        // Multi-point doors do not swing; open ones fade instead.
        this.polyline(g, wall.points)
        g.stroke({
          width,
          color: style.color,
          alpha: wall.open && wall.points.length > 2 ? 0.4 : 0.95,
          cap: 'round',
        })
        continue
      }

      // Closed position as a faint threshold line, the leaf rotated about the hinge.
      g.moveTo(hinge[0], hinge[1]).lineTo(latch[0], latch[1])
      g.stroke({ width: width * 0.4, color: style.color, alpha: 0.3 })
      const dx = latch[0] - hinge[0]
      const dy = latch[1] - hinge[1]
      const cos = Math.cos(-angle)
      const sin = Math.sin(-angle)
      g.moveTo(hinge[0], hinge[1]).lineTo(
        hinge[0] + dx * cos - dy * sin,
        hinge[1] + dx * sin + dy * cos,
      )
      g.stroke({ width, color: style.color, alpha: 0.95, cap: 'round' })
    }
  }

  private polyline(g: Graphics, points: Wall['points']): void {
    const first = points[0]
    if (!first) return
    g.moveTo(first[0], first[1])
    for (let index = 1; index < points.length; index++) {
      const point = points[index]
      if (point) g.lineTo(point[0], point[1])
    }
  }

  /** Small ticks on the left-hand side of each one-way segment. */
  private oneWayTicks(g: Graphics, wall: Wall, color: number): void {
    const length = 10 / this.bucket
    for (let index = 1; index < wall.points.length; index++) {
      const a = wall.points[index - 1]
      const b = wall.points[index]
      if (!a || !b) continue
      const dx = b[0] - a[0]
      const dy = b[1] - a[1]
      const span = Math.hypot(dx, dy)
      if (span === 0) continue
      const mx = (a[0] + b[0]) / 2
      const my = (a[1] + b[1]) / 2
      g.moveTo(mx, my).lineTo(mx + (dy / span) * length, my - (dx / span) * length)
    }
    g.stroke({ width: 2 / this.bucket, color, alpha: 0.95 })
  }
}
