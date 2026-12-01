import {
  buildSegmentIndex,
  computeVisibility,
  hexCenter,
  hexCorners,
  hexKey,
  inRevealedHex,
  inRings,
  pointInPolygon,
  queryOccluders,
  type GridSpec,
  type HexCell,
  type Fog,
  type Point,
  type SegmentIndex,
  type Wall,
} from '@vtt/shared'
import {
  BlurFilter,
  Container,
  Graphics,
  Mesh,
  MeshGeometry,
  RenderTexture,
  Sprite,
  Texture,
  type Renderer,
} from 'pixi.js'
import type { Camera } from '../../canvas/coords'
import { paintOrder } from '../draw/geometry'
import { safeDestroy } from '../images'

/**
 * Dynamic lighting (FR-9).
 *
 * Each light is a fan mesh shaped by its visibility polygon and textured with
 * a radial falloff. The meshes are added together into a screen-sized
 * lightmap that starts at the ambient level, softened by a small blur, and
 * multiplied over the scene: black in the lightmap is black on screen.
 * Players get an ambient floor of `ambientLight` (0 = pitch black); the GM
 * gets at least 0.45, the "dimmed but legible" view.
 *
 * Polygons are cached per light and only recomputed when the light moves or a
 * wall near it changes. Hex cells the GM revealed, and the area whose darkness
 * they erased, are drawn fully lit.
 * A frame only re-renders the lightmap, which is a dozen
 * meshes and a blur, so panning a lit map stays cheap.
 */

export type StageLight = {
  id: string
  x: number
  y: number
  radius: number
  /** 0xRRGGBB */
  color: number
  intensity: number
}

type Bounds = { minX: number; minY: number; maxX: number; maxY: number }

type CachedLight = {
  light: StageLight
  key: string
  polygon: Point[]
  /** Bounds of the lit region; a wall change outside it cannot alter it. */
  bounds: Bounds
  mesh: Mesh
}

/** The lightmap is smooth; half resolution is indistinguishable after the blur. */
const LIGHTMAP_SCALE = 0.5
/** Below this ambient level a point counts as dark for "can the player see it". */
const VISIBLE_AMBIENT = 0.08
/** Inside this fraction of the radius the falloff is still clearly visible. */
const VISIBLE_RADIUS = 0.9
const BLUR_MARGIN = 24

export const GM_AMBIENT_FLOOR = 0.45

export const hexToNumber = (hex: string): number => Number.parseInt(hex.slice(1), 16)

const polygonBounds = (polygon: Point[]): Bounds => {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const point of polygon) {
    minX = Math.min(minX, point.x)
    minY = Math.min(minY, point.y)
    maxX = Math.max(maxX, point.x)
    maxY = Math.max(maxY, point.y)
  }
  return { minX, minY, maxX, maxY }
}

const boundsOverlap = (a: Bounds, b: Bounds) =>
  a.minX <= b.maxX && a.maxX >= b.minX && a.minY <= b.maxY && a.maxY >= b.minY

const wallBounds = (wall: Wall) => {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const [x, y] of wall.points) {
    minX = Math.min(minX, x)
    minY = Math.min(minY, y)
    maxX = Math.max(maxX, x)
    maxY = Math.max(maxY, y)
  }
  return { minX, minY, maxX, maxY }
}

export class LightingLayer {
  /** Screen-space sprite multiplied over the world. */
  readonly overlay = new Sprite()
  private readonly root = new Container()
  private readonly background = new Graphics()
  private readonly lightWorld = new Container()
  /** Revealed hex cells, white in the lightmap. */
  private readonly revealedGraphics = new Graphics()
  private revealed = new Set<string>()
  private revealedCells: readonly HexCell[] | null = null
  private revealedGrid = ''
  private grid: GridSpec | null = null
  /**
   * Erased darkness, painted under the lights: white for the area, the ambient
   * level again for its holes. Lights then add to both as usual.
   */
  private readonly fogGraphics = new Graphics()
  private fog: Fog['rings'] = []
  private fogKey: { rings: Fog['rings']; level: number } | null = null
  private readonly blur = new BlurFilter({ strength: 4, quality: 2 })
  private target: RenderTexture | null = null
  private radial: Texture | null = null

  private index: SegmentIndex = buildSegmentIndex([])
  private walls = new Map<string, Wall>()
  private wallsRevision = -1
  private readonly cache = new Map<string, CachedLight>()
  private floor = 0
  private active = false

  /** Milliseconds spent recomputing polygons in the last update that did any. */
  lastComputeMs = 0
  /** Polygons recomputed since start (for tests and the debug bench). */
  recomputes = 0

  constructor() {
    this.overlay.blendMode = 'multiply'
    this.overlay.visible = false
    this.revealedGraphics.blendMode = 'add'
    this.lightWorld.addChild(this.revealedGraphics)
    this.root.addChild(this.background, this.fogGraphics, this.lightWorld)
    this.root.filters = [this.blur]
  }

  get lightCount(): number {
    return this.cache.size
  }

  /**
   * `floor` is the lightmap's ambient level (0..1). At 1 the scene is fully
   * lit and the whole layer switches off.
   */
  setAmbient(floor: number): void {
    this.floor = Math.max(0, Math.min(1, floor))
    this.active = this.floor < 0.999
    this.overlay.visible = this.active
  }

  get enabled(): boolean {
    return this.active
  }

  /** Rebuilds the occluder index when the walls change and dirties lights near the change. */
  setWalls(walls: Iterable<Wall>, revision: number): void {
    if (revision === this.wallsRevision) return
    this.wallsRevision = revision
    const next = new Map<string, Wall>()
    for (const wall of walls) next.set(wall.id, wall)

    // Unchanged walls keep their object identity (store and editor both reuse
    // references), so a reference diff finds exactly what moved.
    const changed: ReturnType<typeof wallBounds>[] = []
    for (const [id, wall] of next) {
      const before = this.walls.get(id)
      if (before !== wall) {
        changed.push(wallBounds(wall))
        if (before) changed.push(wallBounds(before))
      }
    }
    for (const [id, wall] of this.walls) if (!next.has(id)) changed.push(wallBounds(wall))

    this.walls = next
    this.index = buildSegmentIndex(next.values())
    if (changed.length === 0) return
    // A wall can only change a light it can reach: one that touches the lit
    // region (the blocking door itself lies on its edge). Lights already
    // walled off from the change keep their polygon.
    for (const entry of this.cache.values()) {
      if (changed.some((bounds) => boundsOverlap(bounds, entry.bounds))) entry.key = ''
    }
  }

  /**
   * Hex cells that are always fully lit. Cheap to call every frame: scene
   * patches replace the array, so an unchanged reference means no change.
   */
  setRevealed(cells: readonly HexCell[], grid: GridSpec): void {
    const gridKey = `${grid.type}|${grid.orientation}|${grid.size}|${grid.offsetX}|${grid.offsetY}`
    if (cells === this.revealedCells && gridKey === this.revealedGrid) return
    this.revealedCells = cells
    this.revealedGrid = gridKey
    this.grid = grid
    const hex = grid.type === 'hex'
    this.revealed = new Set(hex ? cells.map(([col, row]) => hexKey(col, row)) : [])
    const graphics = this.revealedGraphics
    graphics.clear()
    if (!hex || cells.length === 0) return
    for (const [col, row] of cells) {
      // A hair larger than the cell so neighbouring cells leave no seam.
      const corners = hexCorners(hexCenter(col, row, grid), grid.size + 0.5, grid.orientation)
      graphics.poly(corners.flatMap((point) => [point.x, point.y])).fill({ color: 0xffffff })
    }
  }

  /** Where the darkness was erased; the area is always fully lit. */
  setFog(rings: Fog['rings']): void {
    this.fog = rings
  }

  private paintFog(level: number): void {
    if (this.fogKey?.rings === this.fog && this.fogKey.level === level) return
    this.fogKey = { rings: this.fog, level }
    this.fogGraphics.clear()
    const dark = (level << 16) | (level << 8) | level
    for (const ring of paintOrder(this.fog)) {
      this.fogGraphics.poly(ring.points).fill({ color: ring.floor ? 0xffffff : dark })
    }
  }

  /** Syncs the light set; returns true when something visible changed. */
  update(lights: StageLight[]): boolean {
    let changed = false
    const seen = new Set<string>()
    const start = performance.now()
    let computed = 0

    for (const light of lights) {
      seen.add(light.id)
      const key = `${light.x}|${light.y}|${light.radius}`
      let entry = this.cache.get(light.id)
      if (!entry) {
        const mesh = new Mesh({ geometry: new MeshGeometry({}), texture: this.radialTexture() })
        mesh.blendMode = 'add'
        this.lightWorld.addChild(mesh)
        entry = {
          light,
          key: '',
          polygon: [],
          bounds: { minX: 0, minY: 0, maxX: 0, maxY: 0 },
          mesh,
        }
        this.cache.set(light.id, entry)
      }
      if (entry.key !== key) {
        entry.polygon = computeVisibility(
          { x: light.x, y: light.y },
          light.radius,
          queryOccluders(this.index, light, light.radius),
        )
        entry.bounds = polygonBounds(entry.polygon)
        this.setGeometry(entry.mesh, light, entry.polygon)
        entry.key = key
        computed += 1
        changed = true
      }
      if (entry.light.color !== light.color || entry.light.intensity !== light.intensity) {
        changed = true
      }
      entry.light = light
      entry.mesh.tint = light.color
      entry.mesh.alpha = light.intensity
    }

    for (const [id, entry] of this.cache) {
      if (seen.has(id)) continue
      entry.mesh.parent?.removeChild(entry.mesh)
      entry.mesh.destroy({ children: true })
      this.cache.delete(id)
      changed = true
    }

    if (computed > 0) {
      this.lastComputeMs = performance.now() - start
      this.recomputes += computed
    }
    return changed
  }

  /** Renders the lightmap for this camera. Call before rendering the stage. */
  render(renderer: Renderer, camera: Camera, width: number, height: number): void {
    if (!this.active) return
    const resolution = Math.max(0.5, renderer.resolution * LIGHTMAP_SCALE)
    if (
      !this.target ||
      this.target.width !== width ||
      this.target.height !== height ||
      this.target.source.resolution !== resolution
    ) {
      if (this.target) safeDestroy(this.target)
      this.target = RenderTexture.create({ width, height, resolution })
      this.overlay.texture = this.target
    }

    const level = Math.round(this.floor * 255)
    this.background.clear()
    this.background
      .rect(-BLUR_MARGIN, -BLUR_MARGIN, width + BLUR_MARGIN * 2, height + BLUR_MARGIN * 2)
      .fill({ color: (level << 16) | (level << 8) | level })
    this.paintFog(level)
    for (const layer of [this.fogGraphics, this.lightWorld]) {
      layer.position.set(camera.x, camera.y)
      layer.scale.set(camera.scale)
    }

    renderer.render({ container: this.root, target: this.target, clear: true })
    this.overlay.position.set(0, 0)
    this.overlay.width = width
    this.overlay.height = height
  }

  /**
   * Can a player see this point? True in ambient light, or well inside a
   * light's polygon. Used to keep hidden tokens out of the player's HUD.
   */
  isLit(point: Point): boolean {
    if (!this.active || this.floor >= VISIBLE_AMBIENT) return true
    if (this.grid && inRevealedHex(point, this.revealed, this.grid)) return true
    if (inRings(this.fog, point.x, point.y)) return true
    for (const entry of this.cache.values()) {
      const { x, y, radius, intensity } = entry.light
      if (intensity <= 0.05) continue
      if (Math.hypot(point.x - x, point.y - y) > radius * VISIBLE_RADIUS) continue
      if (pointInPolygon(point, entry.polygon)) return true
    }
    return false
  }

  /** Polygons by light id, rounded, for the debug bridge and cross-client checks. */
  polygons(): Record<string, [number, number][]> {
    const result: Record<string, [number, number][]> = {}
    for (const [id, entry] of this.cache) {
      result[id] = entry.polygon.map((point) => [
        Math.round(point.x * 10) / 10,
        Math.round(point.y * 10) / 10,
      ])
    }
    return result
  }

  /** After a lost GL context: new textures, and every mesh rebuilt. */
  resetGpu(): void {
    if (this.target) safeDestroy(this.target)
    this.target = null
    if (this.radial) safeDestroy(this.radial)
    this.radial = null
    for (const entry of this.cache.values()) {
      entry.mesh.parent?.removeChild(entry.mesh)
      entry.mesh.destroy({ children: true })
    }
    this.cache.clear()
  }

  destroy(): void {
    this.resetGpu()
    this.root.destroy({ children: true })
  }

  private setGeometry(mesh: Mesh, light: StageLight, polygon: Point[]): void {
    const count = polygon.length
    const positions = new Float32Array((count + 1) * 2)
    const uvs = new Float32Array((count + 1) * 2)
    const indices = new Uint32Array(Math.max(0, count) * 3)
    const span = light.radius * 2
    positions[0] = light.x
    positions[1] = light.y
    uvs[0] = 0.5
    uvs[1] = 0.5
    polygon.forEach((point, index) => {
      positions[(index + 1) * 2] = point.x
      positions[(index + 1) * 2 + 1] = point.y
      uvs[(index + 1) * 2] = (point.x - light.x) / span + 0.5
      uvs[(index + 1) * 2 + 1] = (point.y - light.y) / span + 0.5
      indices[index * 3] = 0
      indices[index * 3 + 1] = index + 1
      indices[index * 3 + 2] = ((index + 1) % count) + 1
    })
    const previous = mesh.geometry
    mesh.geometry = new MeshGeometry({ positions, uvs, indices })
    previous.destroy()
  }

  /** White in the middle, a long warm shoulder, nothing at the radius. */
  private radialTexture(): Texture {
    if (this.radial) return this.radial
    const size = 256
    const canvas = document.createElement('canvas')
    canvas.width = size
    canvas.height = size
    const context = canvas.getContext('2d')
    if (context) {
      const gradient = context.createRadialGradient(
        size / 2,
        size / 2,
        0,
        size / 2,
        size / 2,
        size / 2,
      )
      gradient.addColorStop(0, 'rgba(255,255,255,1)')
      gradient.addColorStop(0.5, 'rgba(255,255,255,0.9)')
      gradient.addColorStop(0.8, 'rgba(255,255,255,0.45)')
      gradient.addColorStop(1, 'rgba(255,255,255,0)')
      context.fillStyle = gradient
      context.fillRect(0, 0, size, size)
    }
    this.radial = Texture.from(canvas)
    return this.radial
  }
}
