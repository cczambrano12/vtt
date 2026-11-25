import {
  feetBetween,
  hexCenter,
  hexCorners,
  HEX_WIDTH,
  rangeBand,
  snapPoint,
  type GridSpec,
  type RangeBand,
  type Scene,
  type Token,
} from '@vtt/shared'
import { Application, Container, Graphics, Sprite, Text, Texture } from 'pixi.js'
import { assetFileUrl, assetPreviewUrl, assetThumbUrl } from '../app/api'
import {
  clampCamera,
  fitCamera,
  MAX_SCALE,
  MIN_SCALE,
  screenToWorld,
  worldToScreen,
  zoomAt,
  type Camera,
  type Vec2,
} from '../canvas/coords'
import { conditionGlyphs, initials, KIND_COLOR, tokenRadius } from './token-visuals'

/**
 * The Phase 3 map stage.
 *
 * Rendering is on demand: the Pixi ticker is stopped and a single rAF is
 * scheduled when something actually changes, so an idle table costs nothing.
 * All input (mouse, pen, touch) goes through one pointer path so panning,
 * pinching, dragging and long-press menus cannot disagree about state.
 */

export type Tool = 'select' | 'measure'

export type StageContextTarget = {
  tokenId: string | null
  /** Screen-space point inside the stage, in CSS pixels. */
  screen: Vec2
  world: Vec2
}

export type MeasureReadout = {
  from: Vec2
  to: Vec2
  feet: number
  band: RangeBand
}

export type StageReadout = {
  scale: number
  cursor: Vec2 | null
}

export type MoveIntent = { id: string; x: number; y: number }

export type StageOptions = {
  host: HTMLElement
  memberToken?: string
  isGm: boolean
  selfMemberId: string | null
  onSelect: (ids: string[]) => void
  onContext: (target: StageContextTarget) => void
  onMeasure: (measure: MeasureReadout | null) => void
  onReadout?: (readout: StageReadout) => void
  onContextLost?: (lost: boolean) => void
  onToolChange?: (tool: Tool) => void
  onDeleteSelection?: () => void
  onMove: (moves: MoveIntent[]) => void
  onPreview?: (id: string, x: number, y: number) => void
}

type TokenView = {
  token: Token
  root: Container
  shadow: Graphics
  disc: Graphics
  art: Sprite
  mask: Graphics
  label: Text
  badge: Text
  lock: Text
  /** Style signature; lets us skip redraws on pure moves. */
  signature: string
  artAssetId: string | null
}

type DragMember = { id: string; startX: number; startY: number }

type DragState = {
  primaryId: string
  members: DragMember[]
  pointerOffset: Vec2
  startWorld: Vec2
  lastPreviewAt: number
  moved: boolean
}

type PressMode = 'tap' | 'pan' | 'token' | 'marquee'

type Press = {
  screen: Vec2
  world: Vec2
  tokenId: string | null
  additive: boolean
  mode: PressMode
  moved: boolean
  panCamera: Camera
}

type Pinch = {
  distance: number
  midpoint: Vec2
  camera: Camera
}

type RemotePreview = { x: number; y: number }

const MIN_HIT_RADIUS = 24
const DRAG_THRESHOLD = 4
const LONG_PRESS_MS = 480
const MAP_PREVIEW_THRESHOLD = 4096
const TOKEN_TEXTURE_LIMIT = 96

const DEG_TO_RAD = Math.PI / 180

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))

const midpoint = (a: Vec2, b: Vec2): Vec2 => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 })
const pointerDistance = (a: Vec2, b: Vec2) => Math.hypot(a.x - b.x, a.y - b.y)

const isEditable = (target: EventTarget | null): boolean => {
  if (!(target instanceof HTMLElement)) return false
  const tag = target.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable
}

const BAND_LABEL: Record<RangeBand, string> = {
  close: 'close',
  near: 'near',
  far: 'far',
  out: 'out of range',
}

const BAND_COLOR: Record<RangeBand, string> = {
  close: '#79e3a2',
  near: '#e6c65a',
  far: '#e89a5a',
  out: '#e05252',
}

export class TableStage {
  private app: Application | null = null
  private readonly world = new Container()
  private readonly mapLayer = new Container()
  private readonly gridLayer = new Graphics()
  private readonly tokenLayer = new Container()
  private readonly hud = new Graphics()
  private readonly labelBg = new Graphics()
  private readonly labelText = new Text({
    text: '',
    style: {
      fontFamily: 'ui-sans-serif, system-ui, sans-serif',
      fontSize: 12,
      fill: '#f0f0f7',
      fontWeight: '600',
    },
  })
  private readonly measureBg = new Graphics()
  private readonly measureText = new Text({
    text: '',
    style: {
      fontFamily: 'ui-sans-serif, system-ui, sans-serif',
      fontSize: 12,
      fill: '#f0f0f7',
      fontWeight: '700',
    },
  })

  private readonly mapSprite = new Sprite()
  private readonly mapPlaceholder = new Graphics()
  private mapTexture: Texture | null = null
  private mapAssetId: string | null = null
  private mapGeneration = 0

  private readonly views = new Map<string, TokenView>()
  private readonly tokenTextures = new Map<string, Texture>()
  private readonly texturePending = new Set<string>()
  private textureEpoch = 0

  private scene: Scene | null = null
  private tokens = new Map<string, Token>()
  private selection: string[] = []
  private hoveredId: string | null = null
  private tool: Tool = 'select'
  private isGm = false
  private selfMemberId: string | null = null

  private camera: Camera = { x: 0, y: 0, scale: 1 }
  private width = 0
  private height = 0
  private hasFitted = false
  private destroyed = false
  private ready = false
  private gridVisible = true
  private gridSignature = ''
  private contextLost = false

  private pointer = new Map<number, Vec2>()
  private pinch: Pinch | null = null
  private press: Press | null = null
  private drag: DragState | null = null
  private spaceHeld = false
  private longPressTimer: ReturnType<typeof setTimeout> | null = null
  private longPressFired = false

  private measure: { from: Vec2; to: Vec2 } | null = null
  private marquee: { from: Vec2; to: Vec2 } | null = null
  private readonly remote = new Map<string, RemotePreview>()
  private readonly remoteTimers = new Map<string, ReturnType<typeof setTimeout>>()

  private frameHandle = 0
  private lastFrameAt = 0
  private frameGap = 0
  private renderCount = 0
  private fps = 0
  private lastReadoutAt = 0
  private cursor: Vec2 | null = null
  private cursorWorld: Vec2 | null = null

  private resizeObserver: ResizeObserver | null = null
  private detachInput: (() => void) | null = null

  constructor(private readonly options: StageOptions) {
    this.isGm = options.isGm
    this.selfMemberId = options.selfMemberId
    this.mapSprite.visible = false
    this.mapSprite.anchor.set(0)
    this.labelText.anchor.set(0.5, 0)
    this.measureText.anchor.set(0.5, 0.5)
  }

  /* ------------------------------- lifecycle ------------------------------ */

  async start(): Promise<void> {
    const host = this.options.host
    const rect = host.getBoundingClientRect()
    const width = Math.max(1, Math.round(rect.width))
    const height = Math.max(1, Math.round(rect.height))

    const app = new Application()
    await app.init({
      background: '#07070b',
      antialias: true,
      width,
      height,
      resolution: Math.min(window.devicePixelRatio || 1, 2),
      autoDensity: true,
      preference: 'webgl',
      powerPreference: 'high-performance',
    })

    if (this.destroyed) {
      app.destroy(true, { children: true })
      return
    }

    this.app = app
    this.width = width
    this.height = height
    app.ticker.autoStart = false
    app.ticker.stop()

    if (!(app.canvas instanceof HTMLCanvasElement)) {
      throw new Error('The renderer did not produce a canvas.')
    }

    host.appendChild(app.canvas)
    app.canvas.style.width = '100%'
    app.canvas.style.height = '100%'
    app.canvas.style.display = 'block'
    app.canvas.style.touchAction = 'none'

    this.tokenLayer.sortableChildren = true
    this.world.addChild(this.mapLayer, this.gridLayer, this.tokenLayer)
    this.mapLayer.addChild(this.mapPlaceholder, this.mapSprite)
    app.stage.addChild(
      this.world,
      this.hud,
      this.labelBg,
      this.labelText,
      this.measureBg,
      this.measureText,
    )

    this.mapPlaceholder.rect(0, 0, 1, 1).fill({ color: 0x12121a })
    this.drawMapPlaceholder()

    this.detachInput = this.attachInput(app.canvas)
    app.canvas.addEventListener('webglcontextlost', this.onContextLost)
    app.canvas.addEventListener('webglcontextrestored', this.onContextRestored)

    this.resizeObserver = new ResizeObserver(() => this.handleResize())
    this.resizeObserver.observe(host)

    this.ready = true
    this.handleResize(true)
    void this.syncMap()
    this.requestRender()
  }

  destroy(): void {
    if (this.destroyed) return
    this.destroyed = true
    this.ready = false
    this.cancelLongPress()
    this.clearRemoteTimers()
    this.detachInput?.()
    this.detachInput = null
    this.resizeObserver?.disconnect()
    this.resizeObserver = null

    if (this.frameHandle !== 0) cancelAnimationFrame(this.frameHandle)
    this.frameHandle = 0

    if (this.app?.canvas instanceof HTMLCanvasElement) {
      this.app.canvas.removeEventListener('webglcontextlost', this.onContextLost)
      this.app.canvas.removeEventListener('webglcontextrestored', this.onContextRestored)
    }

    this.disposeMapTexture()
    this.disposeTokenTextures()

    for (const view of this.views.values()) this.destroyView(view)
    this.views.clear()

    if (this.app) {
      this.app.destroy(true, { children: true })
      this.app = null
    }
  }

  /* ------------------------------- setters -------------------------------- */

  setScene(scene: Scene): void {
    const previous = this.scene
    this.scene = scene
    const mapChanged = previous?.mapAssetId !== scene.mapAssetId
    const resized =
      previous !== null && (previous.width !== scene.width || previous.height !== scene.height)

    this.mapSprite.width = scene.width
    this.mapSprite.height = scene.height
    this.drawMapPlaceholder()
    this.redrawGrid()

    // A new map or a recalibrated world size gets a fresh fit; a grid-only
    // patch must not throw away where the GM is looking.
    if (resized) this.fit()
    else if (!this.hasFitted && this.width > 1 && this.height > 1) this.fit()
    else this.applyCamera()

    if (mapChanged) {
      this.mapAssetId = null
      void this.syncMap()
    }
    this.requestRender()
  }

  setTokens(tokens: Token[]): void {
    const next = new Map<string, Token>()
    for (const token of tokens) next.set(token.id, token)
    this.tokens = next

    for (const [id, view] of this.views) {
      if (!next.has(id)) {
        this.views.delete(id)
        this.destroyView(view)
      }
    }

    for (const token of tokens) {
      let view = this.views.get(token.id)
      if (!view) {
        view = this.createView(token)
        this.views.set(token.id, view)
        this.tokenLayer.addChild(view.root)
      }

      const changed = view.token !== token
      view.token = token
      view.root.zIndex = token.z
      if (changed) {
        const signature = this.styleSignature(token)
        if (signature !== view.signature) {
          view.signature = signature
          this.styleView(view)
        }
        this.ensureArt(view)
      }
      if (!this.drag?.members.some((member) => member.id === token.id)) {
        this.positionView(view)
      }
    }

    this.pruneTokenTextures()
    this.requestRender()
  }

  setSelection(ids: string[]): void {
    const known = ids.filter((id) => this.tokens.has(id))
    if (
      known.length === this.selection.length &&
      known.every((id, index) => id === this.selection[index])
    )
      return
    this.selection = known
    this.requestRender()
  }

  setPermissions(isGm: boolean, selfMemberId: string | null): void {
    this.isGm = isGm
    this.selfMemberId = selfMemberId
  }

  setTool(tool: Tool): void {
    if (this.tool === tool) return
    this.tool = tool
    if (tool !== 'measure') this.clearMeasure()
    this.setCursor(tool === 'measure' ? 'crosshair' : 'grab')
    this.requestRender()
  }

  /* -------------------------------- camera -------------------------------- */

  getCamera(): Camera {
    return { ...this.camera }
  }

  setCamera(camera: Camera): void {
    this.camera = this.clamped(camera)
    this.applyCamera()
  }

  zoomBy(factor: number, anchor?: Vec2): void {
    const point = anchor ?? { x: this.width / 2, y: this.height / 2 }
    this.camera = this.clamped(zoomAt(this.camera, point, factor))
    this.applyCamera()
  }

  fit(): void {
    const scene = this.scene
    const worldWidth = scene?.width ?? 3000
    const worldHeight = scene?.height ?? 2000
    this.camera = fitCamera(this.width, this.height, worldWidth, worldHeight)
    this.hasFitted = true
    this.applyCamera()
  }

  screenSize(): { width: number; height: number } {
    return { width: this.width, height: this.height }
  }

  tokenScreen(id: string): Vec2 | null {
    const view = this.views.get(id)
    if (!view) return null
    return worldToScreen({ x: view.root.x, y: view.root.y }, this.camera)
  }

  perf(): { fps: number; frames: number; tokens: number; textures: number; dpr: number } {
    return {
      fps: Math.round(this.fps),
      frames: this.renderCount,
      tokens: this.views.size,
      textures: this.tokenTextures.size + (this.mapTexture ? 1 : 0),
      dpr: this.app ? this.app.renderer.resolution : 1,
    }
  }

  /**
   * Renders a fixed number of frames back-to-back and reports the average cost
   * of one frame, GPU work included. The browser's requestAnimationFrame
   * cadence is not a reliable performance signal inside a headless test runner,
   * so this measures the renderer directly instead of counting vsync ticks.
   */
  bench(frames = 90): { ms: number; fps: number; frames: number } {
    if (!this.app || this.destroyed || this.contextLost) return { ms: 0, fps: 0, frames: 0 }
    const renderer = this.app.renderer as unknown as { gl?: WebGL2RenderingContext }
    const start = performance.now()
    for (let index = 0; index < frames; index++) {
      // Nudge the camera so every frame is a real, uncached render.
      this.world.position.set(this.camera.x + (index % 2), this.camera.y)
      this.drawHud()
      this.app.renderer.render(this.app.stage)
    }
    renderer.gl?.finish()
    const ms = (performance.now() - start) / frames
    this.applyCamera()
    return {
      ms: Math.round(ms * 100) / 100,
      fps: Math.round(1000 / Math.max(ms, 0.01)),
      frames,
    }
  }

  isReady(): boolean {
    return this.ready && !this.destroyed
  }

  isContextLost(): boolean {
    return this.contextLost
  }

  /* ------------------------------- previews ------------------------------- */

  applyRemotePreview(id: string, x: number, y: number): void {
    if (this.destroyed) return
    if (this.drag?.members.some((member) => member.id === id)) return
    const view = this.views.get(id)
    if (!view) return

    this.remote.set(id, { x, y })
    view.root.position.set(x, y)
    this.requestRender()

    const existing = this.remoteTimers.get(id)
    if (existing) clearTimeout(existing)
    const timer = setTimeout(() => {
      this.remote.delete(id)
      this.remoteTimers.delete(id)
      const current = this.views.get(id)
      if (current && !this.drag?.members.some((member) => member.id === id)) {
        this.positionView(current)
        this.requestRender()
      }
    }, 1400)
    this.remoteTimers.set(id, timer)
  }

  /* ------------------------------- rendering ------------------------------ */

  private requestRender(): void {
    if (this.frameHandle !== 0 || this.destroyed) return
    this.frameHandle = requestAnimationFrame(() => this.renderFrame())
  }

  private renderFrame(): void {
    this.frameHandle = 0
    if (this.destroyed || !this.app || this.contextLost) return

    const now = performance.now()
    if (this.lastFrameAt > 0) {
      const delta = now - this.lastFrameAt
      if (delta < 100) {
        this.frameGap = this.frameGap === 0 ? delta : this.frameGap * 0.85 + delta * 0.15
        this.fps = 1000 / Math.max(1, this.frameGap)
      }
    }
    this.lastFrameAt = now

    this.drawHud()
    this.app.renderer.render(this.app.stage)
    this.renderCount += 1
  }

  private applyCamera(): void {
    this.world.position.set(this.camera.x, this.camera.y)
    this.world.scale.set(this.camera.scale)
    this.redrawGrid()
    this.requestRender()
  }

  private clamped(camera: Camera): Camera {
    const scene = this.scene
    return clampCamera(camera, this.width, this.height, scene?.width ?? 3000, scene?.height ?? 2000)
  }

  private handleResize(force = false): void {
    const rect = this.options.host.getBoundingClientRect()
    const width = Math.max(1, Math.round(rect.width))
    const height = Math.max(1, Math.round(rect.height))
    if (!force && width === this.width && height === this.height) return

    this.width = width
    this.height = height
    this.app?.renderer.resize(width, height)

    if (!this.hasFitted) {
      // Wait for the real scene before choosing a zoom level; the temporary
      // 3000×2000 fallback is almost never the map the GM uploaded.
      if (this.scene) this.fit()
    } else {
      this.camera = this.clamped(this.camera)
      this.applyCamera()
    }
    this.requestRender()
  }

  /* --------------------------------- grid --------------------------------- */

  private gridSpec(): GridSpec {
    const scene = this.scene
    return {
      type: scene?.gridType ?? 'none',
      size: scene?.gridSize ?? 100,
      offsetX: scene?.offsetX ?? 0,
      offsetY: scene?.offsetY ?? 0,
    }
  }

  /**
   * The grid is static world geometry: build it once per calibration and let
   * Pixi cull off-screen geometry. Redrawing every line in screen space on each
   * pan frame is what makes a hex map drop frames on a tablet, so the cache
   * only invalidates when the grid, scene size or a zoom bucket changes.
   */
  private redrawGrid(): void {
    const scene = this.scene
    const spec = this.gridSpec()
    const scale = this.camera.scale
    const bucket = Math.pow(2, Math.round(Math.log2(Math.max(scale, 0.001))))
    const signature = [
      scene?.id ?? '',
      scene?.width ?? 0,
      scene?.height ?? 0,
      scene?.gridType ?? 'none',
      scene?.gridSize ?? 0,
      scene?.offsetX ?? 0,
      scene?.offsetY ?? 0,
      this.gridVisible ? 1 : 0,
      bucket,
    ].join('|')
    if (signature === this.gridSignature) return
    this.gridSignature = signature

    const grid = this.gridLayer
    grid.clear()
    if (!this.gridVisible || !scene || spec.type === 'none') return

    if (spec.type === 'hex') {
      this.drawHexGrid(scene.width, scene.height, spec)
      return
    }

    const spacing = spec.size * scale
    const minor = spacing >= 5
    const lineWidth = 1 / scale

    if (minor) {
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

  private drawHexGrid(width: number, height: number, spec: GridSpec): void {
    const hexWidth = spec.size * HEX_WIDTH
    const rowStep = spec.size * 1.5
    const scale = this.camera.scale
    if (hexWidth * scale < 7) return

    const grid = this.gridLayer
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

  private drawMapPlaceholder(): void {
    const scene = this.scene
    const width = scene?.width ?? 3000
    const height = scene?.height ?? 2000
    const g = this.mapPlaceholder
    g.clear()
    g.rect(0, 0, width, height).fill({ color: 0x12121a })
    g.rect(0, 0, width, height).stroke({ width: 3, color: 0x2b2b38 })
    // A faint diagonal hatch makes an empty scene feel deliberate rather than broken.
    const step = 240
    for (let x = 0; x < width; x += step) {
      g.moveTo(x, 0).lineTo(x + height, height)
    }
    g.stroke({ width: 2, color: 0xffffff, alpha: 0.015 })
    this.mapPlaceholder.visible = !this.mapTexture
  }

  /* ---------------------------------- map --------------------------------- */

  private async syncMap(): Promise<void> {
    const scene = this.scene
    const generation = ++this.mapGeneration
    if (!scene?.mapAssetId) {
      this.disposeMapTexture()
      this.mapAssetId = null
      this.mapSprite.visible = false
      this.mapPlaceholder.visible = true
      this.requestRender()
      return
    }
    if (this.mapAssetId === scene.mapAssetId && this.mapTexture) {
      this.mapSprite.width = scene.width
      this.mapSprite.height = scene.height
      return
    }

    const longest = Math.max(scene.width, scene.height)
    const url =
      longest > MAP_PREVIEW_THRESHOLD
        ? assetPreviewUrl(scene.mapAssetId)
        : assetFileUrl(scene.mapAssetId)

    const bitmap = await this.loadBitmap(url)
    if (!bitmap) return
    if (this.destroyed || generation !== this.mapGeneration) {
      bitmap.close()
      return
    }

    const texture = Texture.from(bitmap)
    this.disposeMapTexture()
    this.mapTexture = texture
    this.mapAssetId = scene.mapAssetId
    this.mapSprite.texture = texture
    this.mapSprite.width = scene.width
    this.mapSprite.height = scene.height
    this.mapSprite.visible = true
    this.mapPlaceholder.visible = false
    this.requestRender()
  }

  private disposeMapTexture(): void {
    if (!this.mapTexture) return
    try {
      this.mapTexture.destroy(true)
    } catch {
      /* the GL context may already be gone */
    }
    this.mapTexture = null
    this.mapSprite.texture = Texture.EMPTY
    this.mapSprite.visible = false
  }

  private async loadBitmap(url: string): Promise<ImageBitmap | null> {
    const headers: Record<string, string> = {}
    if (this.options.memberToken) headers['x-member-token'] = this.options.memberToken
    try {
      const response = await fetch(url, { credentials: 'include', headers })
      if (!response.ok) throw new Error(`image request failed (${response.status})`)
      const blob = await response.blob()
      return await createImageBitmap(blob)
    } catch (error) {
      console.warn('VTT stage: could not load image', url, error)
      return null
    }
  }

  /* --------------------------------- tokens -------------------------------- */

  private styleSignature(token: Token): string {
    return [
      token.w,
      token.h,
      token.rotation,
      token.kind,
      token.assetId ?? '',
      token.conditions.join(','),
      token.locked ? '1' : '0',
      token.name,
    ].join('|')
  }

  private createView(token: Token): TokenView {
    const root = new Container()
    const shadow = new Graphics()
    const disc = new Graphics()
    const art = new Sprite()
    const mask = new Graphics()
    const label = new Text({
      text: initials(token.name),
      style: {
        fontFamily: 'ui-sans-serif, system-ui, sans-serif',
        fontSize: 24,
        fontWeight: '700',
        fill: '#10100a',
      },
    })
    const badge = new Text({
      text: '',
      style: { fontFamily: 'ui-sans-serif, system-ui, sans-serif', fontSize: 18, fill: '#f3f3fa' },
    })
    const lock = new Text({
      text: 'L',
      style: {
        fontFamily: 'ui-sans-serif, system-ui, sans-serif',
        fontSize: 14,
        fontWeight: '700',
        fill: '#1a1405',
      },
    })

    art.anchor.set(0.5)
    art.visible = false
    art.mask = mask
    art.eventMode = 'none'
    label.anchor.set(0.5)
    badge.anchor.set(1, 0)
    lock.anchor.set(0.5)

    root.eventMode = 'none'
    root.addChild(shadow, disc, art, mask, label, badge, lock)

    const view: TokenView = {
      token,
      root,
      shadow,
      disc,
      art,
      mask,
      label,
      badge,
      lock,
      signature: '',
      artAssetId: null,
    }
    view.signature = this.styleSignature(token)
    this.styleView(view)
    this.ensureArt(view)
    return view
  }

  private styleView(view: TokenView): void {
    const token = view.token
    const radius = tokenRadius(token)
    const color = KIND_COLOR[token.kind]

    view.shadow.clear()
    view.shadow.circle(0, radius * 0.08, radius + 2).fill({ color: 0x000000, alpha: 0.35 })

    view.disc.clear()
    view.disc
      .circle(0, 0, radius)
      .fill({ color })
      .stroke({ width: 2, color: 0xf2f2f8, alpha: 0.28 })

    view.mask.clear()
    view.mask.circle(0, 0, radius * 0.94)

    view.label.text = initials(token.name)
    view.label.style.fontSize = Math.max(10, Math.round(radius * 0.9))

    const glyphs = conditionGlyphs(token.conditions)
    view.badge.text = glyphs
    view.badge.visible = glyphs.length > 0
    view.badge.style.fontSize = Math.max(9, Math.round(radius * 0.55))
    view.badge.position.set(radius, -radius * 1.02)

    view.lock.visible = token.locked
    view.lock.style.fontSize = Math.max(8, Math.round(radius * 0.42))
    view.lock.position.set(-radius * 0.72, -radius * 0.72)

    view.root.rotation = token.rotation * DEG_TO_RAD
    view.root.alpha = 1

    if (!token.assetId) {
      view.art.visible = false
      view.label.visible = true
    }
    this.layoutArt(view)
  }

  private layoutArt(view: TokenView): void {
    const texture = view.art.texture
    if (!view.art.visible || !texture || texture === Texture.EMPTY) return
    const radius = tokenRadius(view.token)
    const span = radius * 1.88
    const sourceWidth = texture.width || 1
    const sourceHeight = texture.height || 1
    const scale = Math.max(span / sourceWidth, span / sourceHeight)
    view.art.width = sourceWidth * scale
    view.art.height = sourceHeight * scale
  }

  private ensureArt(view: TokenView): void {
    const assetId = view.token.assetId
    if (!assetId) {
      if (view.artAssetId !== null) {
        view.art.visible = false
        view.label.visible = true
        view.artAssetId = null
      }
      return
    }
    if (view.artAssetId === assetId && view.art.visible) return

    const cached = this.tokenTextures.get(assetId)
    if (cached) {
      this.assignArt(view, assetId, cached)
      return
    }
    void this.loadTokenTexture(assetId)
  }

  private assignArt(view: TokenView, assetId: string, texture: Texture): void {
    view.artAssetId = assetId
    view.art.texture = texture
    view.art.visible = true
    view.label.visible = false
    this.layoutArt(view)
  }

  private async loadTokenTexture(assetId: string): Promise<void> {
    if (this.texturePending.has(assetId)) return
    this.texturePending.add(assetId)
    const epoch = this.textureEpoch
    const bitmap = await this.loadBitmap(assetThumbUrl(assetId))
    this.texturePending.delete(assetId)
    if (!bitmap) return
    if (this.destroyed || epoch !== this.textureEpoch) {
      bitmap.close()
      return
    }
    const texture = Texture.from(bitmap)
    this.tokenTextures.set(assetId, texture)
    for (const view of this.views.values()) {
      if (view.token.assetId === assetId) this.assignArt(view, assetId, texture)
    }
    this.pruneTokenTextures()
    this.requestRender()
  }

  private pruneTokenTextures(): void {
    if (this.tokenTextures.size <= TOKEN_TEXTURE_LIMIT) return
    const used = new Set<string>()
    for (const token of this.tokens.values()) {
      if (token.assetId) used.add(token.assetId)
    }
    for (const [assetId, texture] of this.tokenTextures) {
      if (this.tokenTextures.size <= TOKEN_TEXTURE_LIMIT) break
      if (used.has(assetId)) continue
      this.tokenTextures.delete(assetId)
      try {
        texture.destroy(true)
      } catch {
        /* ignore a lost GL context */
      }
    }
  }

  private disposeTokenTextures(): void {
    this.textureEpoch += 1
    this.texturePending.clear()
    for (const texture of this.tokenTextures.values()) {
      try {
        texture.destroy(true)
      } catch {
        /* the GL context may already be gone */
      }
    }
    this.tokenTextures.clear()
  }

  private destroyView(view: TokenView): void {
    view.root.parent?.removeChild(view.root)
    view.root.destroy({ children: true })
  }

  private positionView(view: TokenView): void {
    const preview = this.remote.get(view.token.id)
    if (preview) {
      view.root.position.set(preview.x, preview.y)
      return
    }
    view.root.position.set(view.token.x, view.token.y)
  }

  private canMove(token: Token): boolean {
    if (this.isGm) return true
    return (
      token.ownerMemberId !== null && token.ownerMemberId === this.selfMemberId && !token.locked
    )
  }

  private viewAt(world: Vec2): TokenView | null {
    const minHit = MIN_HIT_RADIUS / this.camera.scale
    const sorted = [...this.views.values()].sort(
      (a, b) => b.token.z - a.token.z || b.token.createdAt - a.token.createdAt,
    )
    for (const view of sorted) {
      const token = view.token
      const x = view.root.x
      const y = view.root.y
      const halfW = Math.max(token.w / 2, minHit)
      const halfH = Math.max(token.h / 2, minHit)
      if (Math.abs(world.x - x) <= halfW && Math.abs(world.y - y) <= halfH) return view
    }
    return null
  }

  /* --------------------------------- input --------------------------------- */

  private attachInput(canvas: HTMLCanvasElement): () => void {
    const onPointerDown = (event: PointerEvent) => this.onPointerDown(event, canvas)
    const onPointerMove = (event: PointerEvent) => this.onPointerMove(event, canvas)
    const onPointerUp = (event: PointerEvent) => this.onPointerUp(event, canvas)
    const onPointerCancel = (event: PointerEvent) => this.onPointerCancel(event)
    const onPointerLeave = () => this.onPointerLeave()
    const onWheel = (event: WheelEvent) => this.onWheel(event, canvas)
    const onContextMenu = (event: MouseEvent) => this.onContextMenu(event, canvas)
    const onKeyDown = (event: KeyboardEvent) => this.onKeyDown(event)
    const onKeyUp = (event: KeyboardEvent) => this.onKeyUp(event)
    const prevent = (event: Event) => event.preventDefault()

    canvas.addEventListener('pointerdown', onPointerDown)
    canvas.addEventListener('pointermove', onPointerMove)
    canvas.addEventListener('pointerup', onPointerUp)
    canvas.addEventListener('pointercancel', onPointerCancel)
    canvas.addEventListener('pointerleave', onPointerLeave)
    canvas.addEventListener('wheel', onWheel, { passive: false })
    canvas.addEventListener('contextmenu', onContextMenu)
    canvas.addEventListener('dblclick', prevent)
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)

    this.setCursor('grab')

    return () => {
      canvas.removeEventListener('pointerdown', onPointerDown)
      canvas.removeEventListener('pointermove', onPointerMove)
      canvas.removeEventListener('pointerup', onPointerUp)
      canvas.removeEventListener('pointercancel', onPointerCancel)
      canvas.removeEventListener('pointerleave', onPointerLeave)
      canvas.removeEventListener('wheel', onWheel)
      canvas.removeEventListener('contextmenu', onContextMenu)
      canvas.removeEventListener('dblclick', prevent)
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
      this.cancelLongPress()
    }
  }

  private localPoint(canvas: HTMLCanvasElement, event: { clientX: number; clientY: number }): Vec2 {
    const rect = canvas.getBoundingClientRect()
    return { x: event.clientX - rect.left, y: event.clientY - rect.top }
  }

  private onPointerDown(event: PointerEvent, canvas: HTMLCanvasElement): void {
    if (this.contextLost) return
    // Right-click belongs to the context menu; the browser still sends a
    // pointerdown, but starting a pan here would move the map under the menu.
    if (event.button === 2) return

    const point = this.localPoint(canvas, event)
    try {
      canvas.setPointerCapture(event.pointerId)
    } catch {
      /* the pointer may already be gone */
    }
    this.pointer.set(event.pointerId, point)

    if (this.pointer.size === 2) {
      this.cancelLongPress()
      this.cancelDrag()
      this.press = null
      const [a, b] = [...this.pointer.values()]
      if (!a || !b) return
      this.pinch = {
        distance: Math.max(1, pointerDistance(a, b)),
        midpoint: midpoint(a, b),
        camera: { ...this.camera },
      }
      this.setCursor('grabbing')
      return
    }
    if (this.pointer.size > 2) return

    const world = screenToWorld(point, this.camera)

    if (this.tool === 'measure') {
      this.cancelLongPress()
      const start = snapPoint(world, this.gridSpec(), 'cell')
      this.measure = { from: start, to: start }
      this.emitMeasure()
      this.requestRender()
      return
    }

    const hit = this.viewAt(world)
    const additive = event.shiftKey || event.metaKey || event.ctrlKey
    const mode: PressMode = this.spaceHeld
      ? 'pan'
      : hit
        ? this.canMove(hit.token) && !additive
          ? 'token'
          : 'tap'
        : event.shiftKey && this.isGm
          ? 'marquee'
          : 'pan'

    if (hit && !additive && !this.selection.includes(hit.token.id)) {
      this.applySelection([hit.token.id])
    }

    this.press = {
      screen: point,
      world,
      tokenId: hit?.token.id ?? null,
      additive,
      mode,
      moved: false,
      panCamera: { ...this.camera },
    }
    this.longPressFired = false
    this.startLongPress()

    if (mode === 'token') this.setCursor('grabbing')
  }

  private onPointerMove(event: PointerEvent, canvas: HTMLCanvasElement): void {
    const point = this.localPoint(canvas, event)
    const known = this.pointer.has(event.pointerId)

    if (!known) {
      this.updateHover(point)
      return
    }
    this.pointer.set(event.pointerId, point)
    this.cursor = point
    this.cursorWorld = screenToWorld(point, this.camera)
    this.emitReadout(false)

    if (this.pinch && this.pointer.size >= 2) {
      const [a, b] = [...this.pointer.values()]
      if (!a || !b) return
      const scale = clamp(
        this.pinch.camera.scale * (pointerDistance(a, b) / this.pinch.distance),
        MIN_SCALE,
        MAX_SCALE,
      )
      const anchor = screenToWorld(this.pinch.midpoint, this.pinch.camera)
      const centre = midpoint(a, b)
      this.camera = this.clamped({
        scale,
        x: centre.x - anchor.x * scale,
        y: centre.y - anchor.y * scale,
      })
      this.applyCamera()
      return
    }

    if (this.tool === 'measure' && this.measure) {
      this.measure.to = snapPoint(this.cursorWorld, this.gridSpec(), 'cell')
      this.emitMeasure()
      this.requestRender()
      return
    }

    const press = this.press
    if (!press) {
      this.updateHover(point)
      return
    }

    if (!press.moved && pointerDistance(point, press.screen) > DRAG_THRESHOLD) {
      press.moved = true
      this.cancelLongPress()
    }
    if (!press.moved) return

    if (press.mode === 'pan') {
      this.camera = this.clamped({
        scale: press.panCamera.scale,
        x: press.panCamera.x + (point.x - press.screen.x),
        y: press.panCamera.y + (point.y - press.screen.y),
      })
      this.applyCamera()
      return
    }

    if (press.mode === 'marquee') {
      this.marquee = { from: press.world, to: this.cursorWorld }
      this.requestRender()
      return
    }

    if (press.mode === 'token') {
      if (!this.drag) this.beginDrag(press, this.cursorWorld)
      this.dragTo(this.cursorWorld)
    }
  }

  private onPointerUp(event: PointerEvent, canvas: HTMLCanvasElement): void {
    const point = this.localPoint(canvas, event)
    this.pointer.delete(event.pointerId)
    this.cancelLongPress()

    if (this.pinch) {
      if (this.pointer.size < 2) this.pinch = null
      this.setCursor(this.tool === 'measure' ? 'crosshair' : 'grab')
      return
    }

    if (this.tool === 'measure') {
      if (this.measure) this.emitMeasure()
      this.setCursor('crosshair')
      return
    }

    const press = this.press
    this.press = null
    if (!press) return

    if (this.longPressFired) {
      this.longPressFired = false
      this.cancelDrag()
      this.setCursor('grab')
      return
    }

    if (press.mode === 'token') {
      if (this.drag?.moved) this.finishDrag()
      else {
        this.cancelDrag()
        if (press.tokenId) {
          if (press.additive) this.toggleSelection(press.tokenId)
          else this.applySelection([press.tokenId])
        }
      }
      this.setCursor('grab')
      return
    }

    if (press.mode === 'marquee') {
      const rect = this.marquee
      this.marquee = null
      if (rect && press.moved) {
        const minX = Math.min(rect.from.x, rect.to.x)
        const maxX = Math.max(rect.from.x, rect.to.x)
        const minY = Math.min(rect.from.y, rect.to.y)
        const maxY = Math.max(rect.from.y, rect.to.y)
        const hit = [...this.views.values()]
          .filter((view) => {
            const x = view.root.x
            const y = view.root.y
            return x >= minX && x <= maxX && y >= minY && y <= maxY
          })
          .map((view) => view.token.id)
        const result = press.additive ? [...new Set([...this.selection, ...hit])] : hit
        this.applySelection(result)
      } else if (!press.moved) {
        this.applySelection([])
      }
      this.requestRender()
      this.setCursor('grab')
      return
    }

    if (press.mode === 'tap') {
      if (!press.moved && press.tokenId) {
        if (press.additive) this.toggleSelection(press.tokenId)
        else this.applySelection([press.tokenId])
      }
      this.setCursor('grab')
      return
    }

    // A pan that never moved is a click on empty space.
    if (!press.moved) this.applySelection([])
    this.setCursor('grab')
  }

  private onPointerCancel(event: PointerEvent): void {
    this.pointer.delete(event.pointerId)
    this.cancelLongPress()
    this.cancelDrag()
    if (this.pointer.size < 2) this.pinch = null
    this.press = null
    this.marquee = null
    this.setCursor(this.tool === 'measure' ? 'crosshair' : 'grab')
  }

  /** Leaving the canvas aborts hover, but never an in-flight drag. */
  private onPointerLeave(): void {
    if (this.press || this.drag || this.pointer.size > 0) return
    if (this.hoveredId !== null) {
      this.hoveredId = null
      this.requestRender()
    }
    this.setCursor(this.tool === 'measure' ? 'crosshair' : 'grab')
  }

  private onWheel(event: WheelEvent, canvas: HTMLCanvasElement): void {
    event.preventDefault()
    const point = this.localPoint(canvas, event)
    const intensity = event.ctrlKey ? 0.01 : 0.0015
    this.camera = this.clamped(zoomAt(this.camera, point, Math.exp(-event.deltaY * intensity)))
    this.applyCamera()
  }

  private onContextMenu(event: MouseEvent, canvas: HTMLCanvasElement): void {
    event.preventDefault()
    const point = this.localPoint(canvas, event)
    const world = screenToWorld(point, this.camera)
    const hit = this.viewAt(world)
    if (hit && !this.selection.includes(hit.token.id)) this.applySelection([hit.token.id])
    this.options.onContext({ tokenId: hit?.token.id ?? null, screen: point, world })
  }

  private onKeyDown(event: KeyboardEvent): void {
    if (isEditable(event.target)) return

    if (event.code === 'Space' && !this.spaceHeld) {
      this.spaceHeld = true
      this.setCursor('grab')
      return
    }
    if (event.key === 'Escape') {
      if (this.measure || this.tool === 'measure') {
        this.clearMeasure()
        this.tool = 'select'
        this.options.onToolChange?.('select')
        this.setCursor('grab')
      } else {
        this.applySelection([])
      }
      return
    }
    if (event.key === 'Delete' || event.key === 'Backspace') {
      if (this.isGm && this.selection.length > 0) {
        event.preventDefault()
        this.options.onDeleteSelection?.()
      }
      return
    }
    if (event.key === 'm' || event.key === 'M') {
      const tool: Tool = this.tool === 'measure' ? 'select' : 'measure'
      this.setTool(tool)
      this.options.onToolChange?.(tool)
      return
    }
    if (event.key === 'g' || event.key === 'G') {
      this.gridVisible = !this.gridVisible
      this.redrawGrid()
      this.requestRender()
      return
    }
    if (event.key === '0' || event.key === 'f' || event.key === 'F') {
      this.fit()
      return
    }
    if (event.key === '+' || event.key === '=') {
      this.zoomBy(1.2)
      return
    }
    if (event.key === '-') {
      this.zoomBy(1 / 1.2)
    }
  }

  private onKeyUp(event: KeyboardEvent): void {
    if (event.code === 'Space') {
      this.spaceHeld = false
      this.setCursor(this.tool === 'measure' ? 'crosshair' : 'grab')
    }
  }

  private updateHover(point: Vec2): void {
    const world = screenToWorld(point, this.camera)
    const hit = this.viewAt(world)
    this.cursor = point
    this.cursorWorld = world
    const next = hit?.token.id ?? null
    if (next !== this.hoveredId) {
      this.hoveredId = next
      this.setCursor(
        next
          ? this.canMove(hit!.token)
            ? 'grab'
            : 'pointer'
          : this.tool === 'measure'
            ? 'crosshair'
            : 'grab',
      )
      this.requestRender()
    }
    this.emitReadout(false)
  }

  private emitReadout(force: boolean): void {
    const now = performance.now()
    if (!force && now - this.lastReadoutAt < 80) return
    this.lastReadoutAt = now
    this.options.onReadout?.({
      scale: this.camera.scale,
      cursor: this.cursorWorld ? { ...this.cursorWorld } : null,
    })
  }

  private setCursor(cursor: string): void {
    if (this.app?.canvas instanceof HTMLCanvasElement) this.app.canvas.style.cursor = cursor
  }

  /* --------------------------------- drag ---------------------------------- */

  private beginDrag(press: Press, world: Vec2): void {
    if (!press.tokenId) return
    const primary = this.tokens.get(press.tokenId)
    if (!primary) return

    const ids =
      this.selection.includes(primary.id) && this.selection.length > 1
        ? this.selection.filter((id) => {
            const token = this.tokens.get(id)
            return token !== undefined && this.canMove(token)
          })
        : [primary.id]
    if (!ids.includes(primary.id)) ids.unshift(primary.id)

    const members: DragMember[] = []
    for (const id of ids) {
      const token = this.tokens.get(id)
      if (!token) continue
      members.push({ id, startX: token.x, startY: token.y })
    }
    if (members.length === 0) return

    this.drag = {
      primaryId: primary.id,
      members,
      pointerOffset: { x: primary.x - world.x, y: primary.y - world.y },
      startWorld: world,
      lastPreviewAt: 0,
      moved: false,
    }
    this.setCursor('grabbing')
  }

  private dragTo(world: Vec2): void {
    const drag = this.drag
    if (!drag) return
    const primary = this.tokens.get(drag.primaryId)
    if (!primary) return

    const target = snapPoint(
      { x: world.x + drag.pointerOffset.x, y: world.y + drag.pointerOffset.y },
      this.gridSpec(),
      'cell',
    )
    const scene = this.scene
    const deltaX = clamp(target.x, 0, scene?.width ?? Infinity) - primary.x
    const deltaY = clamp(target.y, 0, scene?.height ?? Infinity) - primary.y
    if (Math.abs(deltaX) > 0.01 || Math.abs(deltaY) > 0.01) drag.moved = true

    for (const member of drag.members) {
      const view = this.views.get(member.id)
      if (!view) continue
      const x = clamp(member.startX + deltaX, 0, scene?.width ?? Infinity)
      const y = clamp(member.startY + deltaY, 0, scene?.height ?? Infinity)
      view.root.position.set(x, y)
    }

    const now = performance.now()
    if (now - drag.lastPreviewAt > 50) {
      drag.lastPreviewAt = now
      for (const member of drag.members) {
        const view = this.views.get(member.id)
        if (view) this.options.onPreview?.(member.id, view.root.x, view.root.y)
      }
    }
    this.requestRender()
  }

  private finishDrag(): void {
    const drag = this.drag
    this.drag = null
    if (!drag) return

    const moves: MoveIntent[] = []
    for (const member of drag.members) {
      const view = this.views.get(member.id)
      if (!view) continue
      const x = view.root.x
      const y = view.root.y
      if (Math.abs(x - member.startX) < 0.5 && Math.abs(y - member.startY) < 0.5) continue
      moves.push({ id: member.id, x, y })
    }
    if (moves.length > 0) this.options.onMove(moves)
    this.setCursor('grab')
  }

  private cancelDrag(): void {
    const drag = this.drag
    this.drag = null
    if (!drag) return
    for (const member of drag.members) {
      const view = this.views.get(member.id)
      if (!view) continue
      view.root.position.set(member.startX, member.startY)
    }
    this.requestRender()
  }

  /* ------------------------------- selection ------------------------------- */

  private applySelection(ids: string[]): void {
    const unique = [...new Set(ids)].filter((id) => this.tokens.has(id))
    this.selection = unique
    this.options.onSelect(unique)
    this.requestRender()
  }

  private toggleSelection(id: string): void {
    if (this.selection.includes(id)) {
      this.applySelection(this.selection.filter((entry) => entry !== id))
    } else {
      this.applySelection([...this.selection, id])
    }
  }

  /* ------------------------------- long press ------------------------------ */

  private startLongPress(): void {
    this.cancelLongPress()
    if (typeof window === 'undefined') return
    this.longPressTimer = setTimeout(() => {
      this.longPressTimer = null
      const press = this.press
      if (!press || press.moved) return
      this.longPressFired = true
      this.cancelDrag()
      this.options.onContext({ tokenId: press.tokenId, screen: press.screen, world: press.world })
      navigator.vibrate?.(8)
    }, LONG_PRESS_MS)
  }

  private cancelLongPress(): void {
    if (this.longPressTimer !== null) {
      clearTimeout(this.longPressTimer)
      this.longPressTimer = null
    }
  }

  private clearRemoteTimers(): void {
    for (const timer of this.remoteTimers.values()) clearTimeout(timer)
    this.remoteTimers.clear()
    this.remote.clear()
  }

  /* ------------------------------- measuring ------------------------------- */

  private measureSpec(): GridSpec {
    const grid = this.gridSpec()
    // A hex cell is sqrt(3)·size wide, so use the horizontal pitch when turning
    // distance into Shadowdark's 5 ft cells.
    return grid.type === 'hex' ? { ...grid, size: grid.size * HEX_WIDTH } : grid
  }

  private measureReadout(): MeasureReadout | null {
    if (!this.measure) return null
    const grid = this.measureSpec()
    const feet = feetBetween(this.measure.from, this.measure.to, grid)
    return {
      from: { ...this.measure.from },
      to: { ...this.measure.to },
      feet,
      band: rangeBand(this.measure.from, this.measure.to, grid),
    }
  }

  private emitMeasure(): void {
    this.options.onMeasure(this.measureReadout())
    this.requestRender()
  }

  clearMeasure(): void {
    this.measure = null
    this.options.onMeasure(null)
    this.requestRender()
  }

  /* --------------------------------- HUD ----------------------------------- */

  private drawHud(): void {
    const hud = this.hud
    hud.clear()
    this.labelBg.clear()
    this.labelText.visible = false
    this.measureBg.clear()
    this.measureText.visible = false

    const scale = this.camera.scale

    if (this.marquee) {
      const a = worldToScreen(this.marquee.from, this.camera)
      const b = worldToScreen(this.marquee.to, this.camera)
      const x = Math.min(a.x, b.x)
      const y = Math.min(a.y, b.y)
      hud
        .rect(x, y, Math.abs(a.x - b.x), Math.abs(a.y - b.y))
        .fill({ color: 0xc9a227, alpha: 0.1 })
        .stroke({ width: 1, color: 0xc9a227, alpha: 0.8 })
    }

    for (const id of this.selection) {
      const view = this.views.get(id)
      if (!view) continue
      const point = worldToScreen({ x: view.root.x, y: view.root.y }, this.camera)
      const radius = tokenRadius(view.token) * scale + 4
      hud.circle(point.x, point.y, radius).stroke({ width: 2.5, color: 0xc9a227, alpha: 0.95 })
    }

    // Name plate: the hovered token, or the only selected one.
    const labelId = this.hoveredId ?? (this.selection.length === 1 ? this.selection[0] : null)
    const labelView = labelId ? this.views.get(labelId) : undefined
    if (labelView) {
      const point = worldToScreen({ x: labelView.root.x, y: labelView.root.y }, this.camera)
      const radius = tokenRadius(labelView.token) * scale
      const text = `${labelView.token.name}${labelView.token.locked ? ' · locked' : ''}`
      this.labelText.text = text
      this.labelText.style.fontSize = 12
      const width = this.labelText.width + 14
      const height = 20
      const x = clamp(point.x, width / 2 + 4, this.width - width / 2 - 4)
      const y = Math.min(this.height - height - 4, point.y + radius + 8)
      this.labelBg
        .roundRect(x - width / 2, y, width, height, 5)
        .fill({ color: 0x06060a, alpha: 0.82 })
        .stroke({ width: 1, color: 0x33334a, alpha: 0.9 })
      this.labelText.position.set(x, y + 4)
      this.labelText.visible = true
    }

    const measure = this.measure
    if (measure) {
      const a = worldToScreen(measure.from, this.camera)
      const b = worldToScreen(measure.to, this.camera)
      const span = this.measureSpec().size

      // Shadowdark bands, drawn as faint rings around the origin.
      for (const [feet, alpha] of [
        [5, 0.22],
        [30, 0.14],
        [60, 0.1],
      ] as const) {
        const radius = (feet / 5) * span * scale
        if (radius > 8) hud.circle(a.x, a.y, radius).stroke({ width: 1, color: 0xc9a227, alpha })
      }

      // Dashed line in screen space so the pattern stays constant while zooming.
      const length = Math.hypot(b.x - a.x, b.y - a.y)
      if (length > 0.5) {
        const ux = (b.x - a.x) / length
        const uy = (b.y - a.y) / length
        for (let travelled = 0; travelled < length; travelled += 14) {
          const end = Math.min(length, travelled + 8)
          hud
            .moveTo(a.x + ux * travelled, a.y + uy * travelled)
            .lineTo(a.x + ux * end, a.y + uy * end)
        }
        hud.stroke({ width: 2, color: 0xf0e2a8, alpha: 0.95 })
      }
      hud.circle(a.x, a.y, 4).fill({ color: 0xf0e2a8 })
      hud.circle(b.x, b.y, 4).fill({ color: 0xf0e2a8 })

      const readout = this.measureReadout()
      if (readout) {
        this.measureText.text = `${readout.feet} ft · ${BAND_LABEL[readout.band]}`
        this.measureText.style.fill = BAND_COLOR[readout.band]
        const mid = midpoint(a, b)
        const width = this.measureText.width + 16
        const height = 22
        const x = clamp(mid.x, width / 2 + 4, this.width - width / 2 - 4)
        const y = clamp(mid.y - 18, 4, this.height - height - 4)
        this.measureBg
          .roundRect(x - width / 2, y, width, height, 5)
          .fill({ color: 0x06060a, alpha: 0.86 })
          .stroke({ width: 1, color: 0x33334a, alpha: 0.9 })
        this.measureText.position.set(x, y + height / 2)
        this.measureText.visible = true
      }
    }
  }

  /* ------------------------------- context lost ---------------------------- */

  private onContextLost = (event: Event): void => {
    event.preventDefault()
    this.contextLost = true
    this.options.onContextLost?.(true)
  }

  private onContextRestored = (): void => {
    this.contextLost = false
    this.disposeTokenTextures()
    this.disposeMapTexture()
    this.mapAssetId = null
    for (const view of this.views.values()) {
      view.artAssetId = null
      view.art.visible = false
      view.label.visible = true
    }
    this.options.onContextLost?.(false)
    void this.syncMap()
    for (const view of this.views.values()) this.ensureArt(view)
    this.requestRender()
  }
}
