import type { Drawing, GridSpec, Scene } from '@vtt/shared'
import { Container, Graphics } from 'pixi.js'
import { floorGridLines, paintOrder } from '../draw/geometry'
import { zoomBucket } from './grid'

const ROCK = 0x000000
const FLOOR = 0xb8ae9c
const EDGE = 0x3a332b
const GRID = 0x000000
/** World pixels; the darker line around every room. */
const EDGE_WIDTH = 6

/**
 * A drawn scene: black rock with the floor painted on it. The rock goes below
 * the GM's grid and the floor above it, so the grid shows on rock only for the
 * GM while the floor carries its own darker lines for everyone.
 */
export class DrawingLayer {
  readonly rock = new Graphics()
  readonly floor = new Container()
  private readonly rooms = new Graphics()
  private readonly lines = new Graphics()
  private scene: Scene | null = null
  private drawing: Drawing | null = null
  private grid: GridSpec = { type: 'square', size: 100, offsetX: 0, offsetY: 0 }
  private gridVisible = true
  private bucket = 1
  private roomsKey: unknown = null
  private linesKey = ''

  constructor() {
    this.floor.addChild(this.rooms, this.lines)
  }

  /** `width` and `height` may be a draft canvas size that is not saved yet. */
  setScene(scene: Scene, grid: GridSpec, width: number, height: number): void {
    this.scene = scene
    this.grid = grid
    const drawn = scene.mapKind === 'drawn'
    this.rock.visible = drawn
    this.floor.visible = drawn
    this.rock.clear()
    if (drawn) {
      this.rock.rect(0, 0, width, height).fill({ color: ROCK })
      this.rock.rect(0, 0, width, height).stroke({ width: 3, color: 0x2b2b38 })
    }
    this.update()
  }

  setDrawing(drawing: Drawing | null): void {
    this.drawing = drawing
    this.update()
  }

  setGridVisible(visible: boolean): void {
    this.gridVisible = visible
    this.update()
  }

  setScale(scale: number): void {
    const bucket = zoomBucket(scale)
    if (bucket === this.bucket) return
    this.bucket = bucket
    this.update()
  }

  /** Rings painted, for tests. */
  get ringCount(): number {
    return this.floor.visible ? (this.drawing?.rings.length ?? 0) : 0
  }

  private update(): void {
    const { scene, drawing, grid } = this
    if (!scene || scene.mapKind !== 'drawn') return
    const rings = drawing?.rings ?? []

    if (this.roomsKey !== drawing) {
      this.roomsKey = drawing
      this.linesKey = ''
      this.rooms.clear()
      const order = paintOrder(rings)
      for (const ring of order) {
        this.rooms.poly(ring.points).fill({ color: ring.floor ? FLOOR : ROCK })
      }
      for (const ring of order) {
        this.rooms.poly(ring.points).stroke({ width: EDGE_WIDTH, color: EDGE, join: 'round' })
      }
    }

    const key = [
      this.gridVisible,
      this.bucket,
      grid.size,
      grid.offsetX,
      grid.offsetY,
      scene.width,
      scene.height,
    ].join('|')
    if (key === this.linesKey) return
    this.linesKey = key
    this.lines.clear()
    // Lines closer than a few screen pixels would only grey the floor out.
    if (!this.gridVisible || grid.size * this.bucket < 5) return
    for (const line of floorGridLines(rings, grid, scene.width, scene.height)) {
      this.lines.moveTo(line.x1, line.y1).lineTo(line.x2, line.y2)
    }
    this.lines.stroke({ width: 1 / this.bucket, color: GRID, alpha: 0.22 })
  }
}
