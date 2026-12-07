import {
  cellPitch,
  distance,
  feetBetween,
  firstBlockingWall,
  HEX_WIDTH,
  LIGHT_FADE_MS,
  lightFade,
  rangeBand,
  snapPoint,
  type Drawing,
  type Fog,
  type GridSpec,
  type IntentPayloadMap,
  type Light,
  type Scene,
  type Token,
  type Wall,
  type WallCreate,
  worldToHex,
} from '@vtt/shared'
import { Application, Container, Graphics } from 'pixi.js'
// The production CSP forbids eval (no 'unsafe-eval'); this swaps Pixi's
// generated shader/uniform code for precompiled functions.
import 'pixi.js/unsafe-eval'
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
import { DrawEditor, type DrawEditorState } from './draw/editor'
import { doorHandlePoint, DOOR_HANDLE_PX, Hud, type MeasureReadout } from './hud'
import { DrawingLayer } from './layers/drawing'
import { GridLayer, gridSpecOf, type GridPreview } from './layers/grid'
import { GM_AMBIENT_FLOOR, hexToNumber, LightingLayer, type StageLight } from './layers/lighting'
import { MapLayer } from './layers/map'
import { TokenLayer, type TokenView } from './layers/tokens'
import { WallLayer } from './layers/walls'
import { tokenRadius } from './token-visuals'
import { serverNow } from '../app/clock'
import { WallEditor, type WallEditorState, type WallHit } from './walls/editor'

/**
 * The table stage: camera, render loop and the single pointer state machine.
 * Drawing lives in the layers (`layers/*`) and the HUD; wall editing logic
 * lives in `walls/editor.ts`. This class only routes input and state.
 *
 * Rendering is on demand: the Pixi ticker is stopped and a single rAF is
 * scheduled when something actually changes, so an idle table costs nothing.
 * All input (mouse, pen, touch) goes through one pointer path so panning,
 * pinching, dragging and long-press menus cannot disagree about state.
 */

export type { MeasureReadout } from './hud'

export type Tool = 'select' | 'measure' | 'wall' | 'light' | 'draw' | 'fog'

export type StageContextTarget = {
  tokenId: string | null
  /** The wall under the pointer, when the GM opened the menu in the wall tool. */
  wall: WallHit | null
  /** Screen-space point inside the stage, in CSS pixels. */
  screen: Vec2
  world: Vec2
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
  onDoorToggle?: (id: string, open: boolean) => void
  onWallBatch?: (batch: { put: WallCreate[]; del: string[] }) => void
  onWallEditor?: (state: WallEditorState) => void
  /** Draw tool: sends a finished stroke; false when offline. */
  onStroke?: (stroke: IntentPayloadMap['map:draw']) => boolean
  onDrawEditor?: (state: DrawEditorState) => void
  /** Ctrl/⌘ Z in the draw tool; the server keeps that history. */
  onDrawHistory?: (step: 'undo' | 'redo') => void
  /** The same three for the darkness eraser. */
  onFogStroke?: (stroke: IntentPayloadMap['fog:draw']) => boolean
  onFogEditor?: (state: DrawEditorState) => void
  onFogHistory?: (step: 'undo' | 'redo') => void
  /** Light tool: a tap on empty map asks for a new light here. */
  onLightPlace?: (world: Vec2) => void
  onLightMove?: (id: string, x: number, y: number) => void
  onLightSelect?: (id: string | null) => void
  onLightRemove?: (id: string) => void
  /** The GM toggled "see what players see" (L). */
  onPreviewChange?: (on: boolean) => void
  /** R: open the roll dialog. */
  onRollShortcut?: () => void
}

type DragMember = { id: string; startX: number; startY: number }

type DragState = {
  primaryId: string
  members: DragMember[]
  pointerOffset: Vec2
  lastPreviewAt: number
  moved: boolean
}

/**
 * What a press becomes. `wall` is a press in the wall tool on empty space or a
 * stroke (tap adds a point or selects, drag pans); `vertex` grabs a handle of
 * the selected stroke; `door` is the GM's door toggle handle.
 */
type PressMode =
  'tap' | 'pan' | 'token' | 'marquee' | 'wall' | 'vertex' | 'door' | 'light' | 'lightPlace' | 'draw'

type Press = {
  screen: Vec2
  world: Vec2
  tokenId: string | null
  wallHit: WallHit | null
  doorId: string | null
  lightId: string | null
  additive: boolean
  free: boolean
  /** Wall tool: start a new stroke here even on an existing node (Shift). */
  branch?: boolean
  mode: PressMode
  moved: boolean
  panCamera: Camera
}

type Pinch = {
  distance: number
  midpoint: Vec2
  camera: Camera
  startedAt: number
  /** Movement beyond the tap tolerance turns a two-finger tap into a pinch. */
  moved: boolean
  handled: boolean
}

const MIN_HIT_RADIUS = 24
const DRAG_THRESHOLD = 4
const LONG_PRESS_MS = 480
const DOUBLE_TAP_MS = 320
const DOUBLE_TAP_PX = 24
const TWO_FINGER_TAP_MS = 300
const TWO_FINGER_TAP_PX = 10
const LIGHT_HANDLE_PX = 16
/** A player's own token is always faintly visible to them, even in the dark. */
const SELF_GLOW = { scale: 1.25, intensity: 0.6, color: 0xffffff }

/** Arrow keys as a direction on screen. */
const ARROWS: Record<string, Vec2> = {
  ArrowUp: { x: 0, y: -1 },
  ArrowDown: { x: 0, y: 1 },
  ArrowLeft: { x: -1, y: 0 },
  ArrowRight: { x: 1, y: 0 },
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))
const midpoint = (a: Vec2, b: Vec2): Vec2 => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 })
const pointerDistance = (a: Vec2, b: Vec2) => Math.hypot(a.x - b.x, a.y - b.y)

const isEditable = (target: EventTarget | null): boolean => {
  if (!(target instanceof HTMLElement)) return false
  const tag = target.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable
}

const coarsePointer = (): boolean =>
  typeof window !== 'undefined' &&
  typeof window.matchMedia === 'function' &&
  window.matchMedia('(pointer: coarse)').matches

export class TableStage {
  private app: Application | null = null
  private readonly world = new Container()
  /** World-space layer above the lighting overlay (grid calibration). */
  private readonly overlayWorld = new Container()
  private readonly hud = new Hud()
  private readonly map: MapLayer
  private readonly grid = new GridLayer()
  private readonly drawingLayer = new DrawingLayer()
  private readonly wallLayer = new WallLayer()
  private readonly tokens: TokenLayer
  private readonly lighting = new LightingLayer()
  /** The GM's wall editor; Table drives its panel through this. */
  readonly walls: WallEditor
  /** The GM's map drawing tool; Table drives its panel through this. */
  readonly draw: DrawEditor
  /** The GM's darkness eraser: the same strokes, on any scene. */
  readonly fog: DrawEditor
  /** The edge of the erased area, shown while the eraser is in use. */
  private readonly fogOutline = new Graphics()

  private scene: Scene | null = null
  private selection: string[] = []
  private hoveredId: string | null = null
  private hoveredDoorId: string | null = null
  private tool: Tool = 'select'
  private isGm = false
  private selfMemberId: string | null = null
  private wallDebug = false
  private currentTurn: string | null = null
  private staticLights: Light[] = []
  private selectedLightId: string | null = null
  private lightDrag: { id: string; x: number; y: number } | null = null
  private playerPreview = false
  private wallStateKey = ''
  private wallStateSelected: Wall | null = null

  private camera: Camera = { x: 0, y: 0, scale: 1 }
  private width = 0
  private height = 0
  private hasFitted = false
  private destroyed = false
  /** Redraws while a token light is burning down (rendering is otherwise on demand). */
  private readonly fadeTimer = setInterval(() => {
    if (this.hasFadingLight()) this.requestRender()
  }, 1000)
  private ready = false
  private contextLost = false

  private pointer = new Map<number, Vec2>()
  private pinch: Pinch | null = null
  private press: Press | null = null
  private drag: DragState | null = null
  private spaceHeld = false
  private altHeld = false
  /** Shift on a wall node starts a new stroke from it instead of selecting it. */
  private shiftHeld = false
  private longPressTimer: ReturnType<typeof setTimeout> | null = null
  private longPressFired = false
  private lastTap: { at: number; screen: Vec2 } | null = null

  private measure: { from: Vec2; to: Vec2 } | null = null
  private marquee: { from: Vec2; to: Vec2 } | null = null

  private frameHandle = 0
  private lastFrameAt = 0
  private frameGap = 0
  private renderCount = 0
  private fps = 0
  private lastReadoutAt = 0
  private cursorWorld: Vec2 | null = null

  private resizeObserver: ResizeObserver | null = null
  private detachInput: (() => void) | null = null

  constructor(private readonly options: StageOptions) {
    this.isGm = options.isGm
    this.selfMemberId = options.selfMemberId
    const isDestroyed = () => this.destroyed
    this.map = new MapLayer(options.memberToken, () => this.requestRender(), isDestroyed)
    this.tokens = new TokenLayer(
      options.memberToken,
      () => this.requestRender(),
      (id) => this.drag?.members.some((member) => member.id === id) ?? false,
      isDestroyed,
      (token) => this.showsHp(token),
    )
    this.walls = new WallEditor({
      sceneId: () => this.scene?.id ?? '',
      commit: (batch) => this.options.onWallBatch?.(batch),
      onChange: () => {
        this.syncWalls()
        this.publishWallState()
      },
    })
    this.draw = new DrawEditor({
      send: (stroke) => this.options.onStroke?.(stroke) ?? false,
      center: () => screenToWorld({ x: this.width / 2, y: this.height / 2 }, this.camera),
      onChange: () => {
        this.publishDrawState()
        this.requestRender()
      },
    })
    this.fog = new DrawEditor({
      tool: 'circle',
      send: (stroke) => this.options.onFogStroke?.(stroke) ?? false,
      center: () => screenToWorld({ x: this.width / 2, y: this.height / 2 }, this.camera),
      onChange: () => {
        this.publishFogState()
        this.requestRender()
      },
    })
    this.fogOutline.visible = false
    this.walls.handleScale = coarsePointer() ? 1.35 : 1
    this.wallLayer.setVisibility(this.isGm)
  }

  /**
   * Tells React about the editor only when something the panel shows changed.
   * The editor reports every hover and every server echo; forwarding those
   * would re-render the table on each pointer move and, from inside React
   * effects, cascade into nested updates.
   */
  private publishWallState(): void {
    const state = this.walls.state()
    const key = [
      state.style.kind,
      state.style.blocksLight,
      state.style.blocksMove,
      state.draftPoints,
      state.canUndo,
      state.canRedo,
    ].join('|')
    if (key === this.wallStateKey && state.selected === this.wallStateSelected) return
    this.wallStateKey = key
    this.wallStateSelected = state.selected
    this.options.onWallEditor?.(state)
  }

  private drawStateKey = ''
  private fogStateKey = ''

  /** Like `publishWallState`: hovering must not re-render the panel. */
  private publishDrawState(): void {
    const state = this.draw.state()
    const key = `${state.mode}|${state.tool}|${state.radius}`
    if (key === this.drawStateKey) return
    this.drawStateKey = key
    this.options.onDrawEditor?.(state)
  }

  private publishFogState(): void {
    const state = this.fog.state()
    const key = `${state.mode}|${state.tool}|${state.radius}`
    if (key === this.fogStateKey) return
    this.fogStateKey = key
    this.options.onFogEditor?.(state)
  }

  /** The editor behind the current tool, when that tool paints strokes. */
  private strokeEditor(): DrawEditor | null {
    if (!this.isGm) return null
    if (this.tool === 'draw') return this.draw
    return this.tool === 'fog' ? this.fog : null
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

    this.world.addChild(
      this.map.container,
      this.drawingLayer.rock,
      this.grid.graphics,
      this.drawingLayer.floor,
      this.wallLayer.container,
      this.tokens.container,
    )
    this.overlayWorld.addChild(this.fogOutline, this.grid.calibration)
    app.stage.addChild(this.world, this.lighting.overlay, this.overlayWorld, this.hud.container)

    this.detachInput = this.attachInput(app.canvas)
    app.canvas.addEventListener('webglcontextlost', this.onContextLost)
    app.canvas.addEventListener('webglcontextrestored', this.onContextRestored)

    this.resizeObserver = new ResizeObserver(() => this.handleResize())
    this.resizeObserver.observe(host)

    this.ready = true
    this.handleResize(true)
    void this.map.sync()
    this.requestRender()
  }

  destroy(): void {
    if (this.destroyed) return
    this.destroyed = true
    this.ready = false
    clearInterval(this.fadeTimer)
    this.cancelLongPress()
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

    this.draw.destroy()
    this.fog.destroy()
    this.map.dispose()
    this.tokens.destroy()
    this.lighting.destroy()

    if (this.app) {
      this.app.destroy(true, { children: true })
      this.app = null
    }
  }

  /* ------------------------------- setters -------------------------------- */

  /** Show draft calibration values over the map (GM), or `null` to stop. */
  setGridPreview(preview: GridPreview | null): void {
    this.gridPreview = preview
    this.grid.setPreview(preview)
    this.grid.update(this.scene, this.camera.scale)
    // The draft world size stretches the map image, so the GM sees the
    // picture move under the grid while scaling it.
    if (this.scene) {
      this.map.setScene(this.mapScene(this.scene))
      this.syncDrawing()
    }
    this.requestRender()
  }

  private gridPreview: GridPreview | null = null

  private mapScene(scene: Scene): Scene {
    const preview = this.gridPreview
    return preview ? { ...scene, width: preview.width, height: preview.height } : scene
  }

  setScene(scene: Scene): void {
    const previous = this.scene
    this.scene = scene
    const resized =
      previous !== null && (previous.width !== scene.width || previous.height !== scene.height)
    const moved = previous !== null && previous.id !== scene.id
    if (moved) this.leaveScene()

    this.map.setScene(this.mapScene(scene))
    this.walls.setGrid(this.gridSpec())
    this.draw.setScene(this.gridSpec(), scene.width, scene.height)
    this.fog.setScene(this.gridSpec(), scene.width, scene.height)
    this.syncDrawing()
    if (this.tool === 'draw' && scene.mapKind !== 'drawn') this.changeTool('select')
    this.grid.update(scene, this.camera.scale)

    // A new map or a recalibrated world size gets a fresh fit; a grid-only
    // patch must not throw away where the GM is looking.
    if (moved || resized) this.fit()
    else if (!this.hasFitted && this.width > 1 && this.height > 1) this.fit()
    else this.applyCamera()
    this.requestRender()
  }

  /** Another scene: whatever was in progress was about the last one. */
  private leaveScene(): void {
    this.cancelLongPress()
    this.cancelDrag()
    this.walls.resetHistory()
    for (const editor of [this.draw, this.fog]) {
      editor.cancel()
      editor.settleAll()
    }
    this.press = null
    this.marquee = null
    this.lightDrag = null
    this.hoveredId = null
    this.hoveredDoorId = null
    this.clearMeasure()
  }

  setDrawing(drawing: Drawing | null): void {
    this.drawingLayer.setDrawing(drawing)
    this.walls.setOutline(drawing?.rings ?? [])
    this.requestRender()
  }

  setFog(fog: Fog | null): void {
    const rings = fog?.rings ?? []
    this.lighting.setFog(rings)
    this.fogOutline.clear()
    for (const ring of rings) this.fogOutline.poly(ring.flatMap(([x, y]) => [x, y]))
    if (rings.length > 0) this.fogOutline.stroke({ color: 0xf0e2a8, alpha: 0.8, pixelLine: true })
    this.requestRender()
  }

  /** The server answered a stroke, or (null) every preview is void. */
  strokeSettled(requestId: string | null): void {
    for (const editor of [this.draw, this.fog]) {
      if (requestId === null) editor.settleAll()
      else editor.settle(requestId)
    }
  }

  /** Grid lines on bare rock would show players how far the map goes. */
  private syncDrawing(): void {
    const scene = this.scene
    if (!scene) return
    const { width, height } = this.mapScene(scene)
    this.drawingLayer.setScene(scene, this.gridSpec(), width, height)
    this.grid.graphics.visible = scene.mapKind !== 'drawn' || this.isGm
  }

  setTokens(tokens: Token[]): void {
    this.tokens.setTokens(tokens)
    this.requestRender()
  }

  setWalls(walls: Wall[]): void {
    this.walls.setWalls(walls)
  }

  setSelection(ids: string[]): void {
    const known = ids.filter((id) => this.tokens.tokens.has(id))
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
    this.wallLayer.setVisibility(isGm)
    this.syncDrawing()
    this.tokens.setHpRule((token) => this.showsHp(token))
    this.syncWalls()
  }

  /** The GM sees every HP bar; players see the party's and their own, never a monster's. */
  private showsHp(token: Token): boolean {
    if (this.isGm) return true
    return (
      token.kind === 'pc' ||
      (token.ownerMemberId !== null && token.ownerMemberId === this.selfMemberId)
    )
  }

  /** The token whose turn it is in combat, ringed for everyone who can see it. */
  setCurrentTurn(tokenId: string | null): void {
    if (this.currentTurn === tokenId) return
    this.currentTurn = tokenId
    this.requestRender()
  }

  setTool(tool: Tool): void {
    if (!this.isGm && tool !== 'select' && tool !== 'measure') return
    if (tool === 'draw' && this.scene?.mapKind !== 'drawn') return
    if (this.tool === tool) return
    const strokes = this.strokeEditor()
    strokes?.cancel()
    strokes?.setHover(null)
    if (this.tool === 'light') this.selectLight(null)
    if (this.tool === 'wall') {
      this.walls.cancel()
      this.walls.setHover(null, this.camera.scale)
    }
    this.tool = tool
    this.fogOutline.visible = tool === 'fog'
    if (tool !== 'measure') this.clearMeasure()
    this.setCursor(this.idleCursor())
    this.requestRender()
  }

  getTool(): Tool {
    return this.tool
  }

  /** Draws every segment, endpoint and normal over the map (GM debugging). */
  setLights(lights: Light[]): void {
    this.staticLights = lights
    // The echo of a light drag has landed (or something replaced it).
    if (this.lightDrag && this.press?.mode !== 'light') this.lightDrag = null
    if (this.selectedLightId && !lights.some((light) => light.id === this.selectedLightId)) {
      this.selectLight(null)
    }
    this.requestRender()
  }

  /** GM only: render the table exactly as players see it (L). */
  setPlayerPreview(on: boolean): void {
    if (this.playerPreview === on) return
    this.playerPreview = on
    this.requestRender()
  }

  getPlayerPreview(): boolean {
    return this.playerPreview
  }

  selectLight(id: string | null): void {
    if (this.selectedLightId === id) return
    this.selectedLightId = id
    this.options.onLightSelect?.(id)
    this.requestRender()
  }

  /** Floor rings painted and strokes in flight, for the debug bridge. */
  drawStats(): { rings: number; ghosts: ReturnType<DrawEditor['ghosts']> } {
    const editor = this.strokeEditor() ?? this.draw
    return { rings: this.drawingLayer.ringCount, ghosts: editor.ghosts() }
  }

  /** Lighting numbers for the debug bridge and the E2E bench. */
  lightingStats(): { enabled: boolean; lights: number; lastComputeMs: number; recomputes: number } {
    return {
      enabled: this.lighting.enabled,
      lights: this.lighting.lightCount,
      lastComputeMs: Math.round(this.lighting.lastComputeMs * 100) / 100,
      recomputes: this.lighting.recomputes,
    }
  }

  lightPolygons(): Record<string, [number, number][]> {
    return this.lighting.polygons()
  }

  /** Input state machine snapshot, for the debug bridge. */
  inputState(): { tool: Tool; pointers: number; press: string | null; pinch: boolean } {
    return {
      tool: this.tool,
      pointers: this.pointer.size,
      press: this.press?.mode ?? null,
      pinch: this.pinch !== null,
    }
  }

  /** Whether the local viewer can see a world point (always true for the GM). */
  canSee(point: Vec2): boolean {
    if (this.isGm && !this.playerPreview) return true
    return this.lighting.isLit(point)
  }

  setWallDebug(on: boolean): void {
    this.wallDebug = on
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
    const worldWidth = this.scene?.width ?? 3000
    const worldHeight = this.scene?.height ?? 2000
    this.camera = fitCamera(this.width, this.height, worldWidth, worldHeight)
    this.hasFitted = true
    this.applyCamera()
  }

  screenSize(): { width: number; height: number } {
    return { width: this.width, height: this.height }
  }

  tokenScreen(id: string): Vec2 | null {
    const view = this.tokens.views.get(id)
    if (!view) return null
    return worldToScreen({ x: view.root.x, y: view.root.y }, this.camera)
  }

  worldToScreen(point: Vec2): Vec2 {
    return worldToScreen(point, this.camera)
  }

  perf(): {
    fps: number
    frames: number
    tokens: number
    walls: number
    lights: number
    textures: number
    dpr: number
  } {
    return {
      fps: Math.round(this.fps),
      frames: this.renderCount,
      tokens: this.tokens.views.size,
      walls: this.walls.walls.size,
      lights: this.lighting.lightCount,
      textures: this.tokens.textureCount + (this.map.hasTexture ? 1 : 0),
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
      this.lighting.render(
        this.app.renderer,
        { ...this.camera, x: this.camera.x + (index % 2) },
        this.width,
        this.height,
      )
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

  applyRemotePreview(id: string, x: number, y: number): void {
    if (this.destroyed) return
    this.tokens.applyRemotePreview(id, x, y)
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

    // A door mid-swing keeps asking for frames until it settles.
    if (this.wallLayer.tick(now)) this.requestRender()
    this.updateLighting()
    this.drawHud()
    this.app.renderer.render(this.app.stage)
    this.renderCount += 1
  }

  /**
   * Gathers every light (static, token-attached, and a player's own-token
   * glow) at its on-screen position, so a dragged torch lights the way as it
   * moves, then renders the lightmap for this frame.
   */
  private updateLighting(): void {
    if (!this.app) return
    const ambient = this.scene?.ambientLight ?? 1
    const asPlayer = !this.isGm || this.playerPreview
    // Drawing in the dark would be guesswork; only the GM's own view lights up.
    if (this.tool === 'draw' && this.isGm) this.lighting.setAmbient(1)
    else this.lighting.setAmbient(asPlayer ? ambient : Math.max(ambient, GM_AMBIENT_FLOOR))
    if (!this.lighting.enabled) return
    this.lighting.setRevealed(this.scene?.revealedHexes ?? [], this.gridSpec())
    this.lighting.setWalls(this.walls.walls.values(), this.walls.revision)
    this.lighting.update(this.collectLights())
    this.lighting.render(this.app.renderer, this.camera, this.width, this.height)
  }

  /** Whether any token light is in its last minutes (or just ran out). */
  private hasFadingLight(): boolean {
    const now = serverNow()
    for (const view of this.tokens.views.values()) {
      const light = view.token.light
      if (!light?.enabled || light.expiresAt == null) continue
      const left = light.expiresAt - now
      if (left < LIGHT_FADE_MS && left > -5_000) return true
    }
    return false
  }

  private collectLights(): StageLight[] {
    const lights: StageLight[] = []
    for (const light of this.staticLights) {
      if (!light.enabled) continue
      const drag = this.lightDrag?.id === light.id ? this.lightDrag : null
      lights.push({
        id: light.id,
        x: drag?.x ?? light.x,
        y: drag?.y ?? light.y,
        radius: light.radius,
        color: hexToNumber(light.color),
        intensity: light.intensity,
      })
    }
    const now = serverNow()
    for (const view of this.tokens.views.values()) {
      const token = view.token
      const x = view.root.x
      const y = view.root.y
      // A timed light dims over its last minutes and is gone at expiry, even
      // before the server's removal arrives.
      const fade = token.light?.enabled ? lightFade(token.light, now) : 0
      if (token.light && fade > 0) {
        lights.push({
          id: `tok:${token.id}`,
          x,
          y,
          radius: token.light.radius,
          color: hexToNumber(token.light.color),
          intensity: token.light.intensity * fade,
        })
      }
      if (!this.isGm && token.ownerMemberId !== null && token.ownerMemberId === this.selfMemberId) {
        lights.push({
          id: `self:${token.id}`,
          x,
          y,
          radius: tokenRadius(token) * SELF_GLOW.scale,
          color: SELF_GLOW.color,
          intensity: SELF_GLOW.intensity,
        })
      }
    }
    return lights
  }

  private syncWalls(): void {
    if (this.wallLayer.update(this.walls.walls.values(), this.walls.revision, this.camera.scale)) {
      this.requestRender()
    }
    this.requestRender()
  }

  private applyCamera(): void {
    this.world.position.set(this.camera.x, this.camera.y)
    this.world.scale.set(this.camera.scale)
    this.overlayWorld.position.set(this.camera.x, this.camera.y)
    this.overlayWorld.scale.set(this.camera.scale)
    this.drawingLayer.setScale(this.camera.scale)
    this.grid.update(this.scene, this.camera.scale)
    this.wallLayer.update(this.walls.walls.values(), this.walls.revision, this.camera.scale)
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

  private gridSpec(): GridSpec {
    return gridSpecOf(this.scene)
  }

  private drawHud(): void {
    // Players never get a ring or a name plate for a token they cannot see.
    const seen = (view: TokenView) => this.canSeeToken(view)
    const selection = this.selection
      .map((id) => this.tokens.views.get(id))
      .filter((view): view is TokenView => view !== undefined && seen(view))
    const labelId = this.hoveredId ?? (this.selection.length === 1 ? this.selection[0] : null)
    const labelView = labelId ? this.tokens.views.get(labelId) : undefined
    const editing = this.tool === 'wall' && this.isGm
    const lightTool = this.tool === 'light' && this.isGm

    this.hud.draw({
      camera: this.camera,
      strokes: this.strokeEditor()?.ghosts() ?? [],
      width: this.width,
      height: this.height,
      marquee: this.marquee,
      selection,
      turn: (() => {
        const view = this.currentTurn ? this.tokens.views.get(this.currentTurn) : undefined
        return view && seen(view) ? view : null
      })(),
      label: labelView && seen(labelView) ? labelView : null,
      measure: this.measure
        ? {
            ...this.measure,
            readout: this.measureReadout(),
            cellSize: this.measureSpec().size,
          }
        : null,
      walls: {
        editing,
        draft: editing ? this.walls.draft : null,
        hover: editing ? this.walls.hover : null,
        selected: editing ? this.walls.selected() : null,
        doors: this.isGm ? this.doors() : [],
        hoveredDoorId: this.hoveredDoorId,
        debugWalls: this.isGm && this.wallDebug ? [...this.walls.walls.values()] : null,
        handleScale: this.walls.handleScale,
      },
      lights: {
        editing: lightTool,
        items: lightTool
          ? this.staticLights.map((light) =>
              this.lightDrag?.id === light.id
                ? { ...light, x: this.lightDrag.x, y: this.lightDrag.y }
                : light,
            )
          : [],
        selectedId: this.selectedLightId,
        handleScale: this.walls.handleScale,
      },
    })
  }

  private canSeeToken(view: TokenView): boolean {
    const token = view.token
    if (!this.isGm && token.ownerMemberId !== null && token.ownerMemberId === this.selfMemberId) {
      return true
    }
    return this.canSee({ x: view.root.x, y: view.root.y })
  }

  /** The static light handle under a screen point (light tool). */
  private lightAt(screen: Vec2): Light | null {
    const radius = LIGHT_HANDLE_PX * this.walls.handleScale
    let best: Light | null = null
    let bestDistance = radius
    for (const light of this.staticLights) {
      const d = distance(screen, worldToScreen(light, this.camera))
      if (d <= bestDistance) {
        best = light
        bestDistance = d
      }
    }
    return best
  }

  /* --------------------------------- tokens -------------------------------- */

  private canMove(token: Token): boolean {
    if (this.isGm) return true
    return (
      token.ownerMemberId !== null && token.ownerMemberId === this.selfMemberId && !token.locked
    )
  }

  /** Topmost token under a point that the viewer can see (players cannot grab what is dark). */
  private tokenAt(world: Vec2) {
    return this.tokens.viewAt(world, MIN_HIT_RADIUS / this.camera.scale, (view) =>
      this.canSeeToken(view),
    )
  }

  /* ---------------------------------- doors -------------------------------- */

  private doors(): Wall[] {
    const doors: Wall[] = []
    for (const wall of this.walls.walls.values()) if (wall.kind === 'door') doors.push(wall)
    return doors
  }

  /** The GM's door toggle handle under a screen point, if any. */
  private doorAt(screen: Vec2): Wall | null {
    if (!this.isGm) return null
    const radius = DOOR_HANDLE_PX * this.walls.handleScale
    let best: Wall | null = null
    let bestDistance = radius
    for (const door of this.doors()) {
      const point = doorHandlePoint(door)
      if (!point) continue
      const d = distance(screen, worldToScreen(point, this.camera))
      if (d <= bestDistance) {
        best = door
        bestDistance = d
      }
    }
    return best
  }

  toggleDoor(id: string): void {
    const door = this.walls.walls.get(id)
    if (!door || !this.isGm) return
    this.options.onDoorToggle?.(id, !door.open)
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
    this.altHeld = event.altKey
    this.shiftHeld = event.shiftKey

    if (this.pointer.size === 2) {
      // A second finger: abandon whatever the first one started and pinch.
      this.cancelLongPress()
      this.cancelDrag()
      this.walls.cancelVertexDrag()
      this.strokeEditor()?.cancel()
      this.press = null
      const [a, b] = [...this.pointer.values()]
      if (!a || !b) return
      this.pinch = {
        distance: Math.max(1, pointerDistance(a, b)),
        midpoint: midpoint(a, b),
        camera: { ...this.camera },
        startedAt: performance.now(),
        moved: false,
        handled: false,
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
      return
    }

    const base = {
      screen: point,
      world,
      tokenId: null,
      wallHit: null,
      doorId: null,
      lightId: null,
      additive: event.shiftKey || event.metaKey || event.ctrlKey,
      free: event.altKey,
      moved: false,
      panCamera: { ...this.camera },
    }

    const strokes = this.strokeEditor()
    if (strokes) {
      const pan = this.spaceHeld || event.button === 1
      this.press = { ...base, mode: pan ? 'pan' : 'draw' }
      if (pan) return
      strokes.setHover(null)
      strokes.setModifiers({ free: event.altKey, invert: event.shiftKey })
      strokes.begin(world)
      return
    }

    if (this.tool === 'light' && this.isGm) {
      const light = this.spaceHeld ? null : this.lightAt(point)
      const mode: PressMode = this.spaceHeld ? 'pan' : light ? 'light' : 'lightPlace'
      this.press = { ...base, lightId: light?.id ?? null, mode }
      if (light) {
        this.selectLight(light.id)
        this.setCursor('grabbing')
      }
      return
    }

    if (this.tool === 'wall' && this.isGm) {
      const hit = this.spaceHeld ? null : this.walls.hitTest(world, this.camera.scale)
      const branch = event.shiftKey && !this.walls.draft
      const mode: PressMode = this.spaceHeld
        ? 'pan'
        : hit?.type === 'vertex' && !this.walls.draft && !branch
          ? 'vertex'
          : 'wall'
      this.press = { ...base, wallHit: hit, mode, branch }
      this.longPressFired = false
      this.startLongPress()
      if (mode === 'vertex') this.setCursor('grabbing')
      return
    }

    const hit = this.tokenAt(world)
    const door = hit || this.spaceHeld ? null : this.doorAt(point)
    const mode: PressMode = this.spaceHeld
      ? 'pan'
      : hit
        ? this.canMove(hit.token) && !base.additive
          ? 'token'
          : 'tap'
        : door
          ? 'door'
          : event.shiftKey && this.isGm
            ? 'marquee'
            : 'pan'

    if (hit && !base.additive && !this.selection.includes(hit.token.id)) {
      this.applySelection([hit.token.id])
    }

    this.press = { ...base, tokenId: hit?.token.id ?? null, doorId: door?.id ?? null, mode }
    this.longPressFired = false
    this.startLongPress()

    if (mode === 'token') this.setCursor('grabbing')
  }

  private onPointerMove(event: PointerEvent, canvas: HTMLCanvasElement): void {
    const point = this.localPoint(canvas, event)
    this.altHeld = event.altKey
    this.shiftHeld = event.shiftKey
    const known = this.pointer.has(event.pointerId)

    if (!known) {
      this.updateHover(point)
      return
    }
    this.pointer.set(event.pointerId, point)
    this.cursorWorld = screenToWorld(point, this.camera)
    this.emitReadout(false)

    if (this.pinch && this.pointer.size >= 2) {
      const [a, b] = [...this.pointer.values()]
      if (!a || !b) return
      const centre = midpoint(a, b)
      const spread = Math.abs(pointerDistance(a, b) - this.pinch.distance)
      if (
        spread > TWO_FINGER_TAP_PX ||
        pointerDistance(centre, this.pinch.midpoint) > TWO_FINGER_TAP_PX
      ) {
        this.pinch.moved = true
      }
      const scale = clamp(
        this.pinch.camera.scale * (pointerDistance(a, b) / this.pinch.distance),
        MIN_SCALE,
        MAX_SCALE,
      )
      const anchor = screenToWorld(this.pinch.midpoint, this.pinch.camera)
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
      return
    }

    const press = this.press
    if (!press) {
      this.updateHover(point)
      return
    }

    if (press.mode === 'draw') {
      press.moved = true
      const strokes = this.strokeEditor()
      strokes?.setModifiers({ free: event.altKey, invert: event.shiftKey })
      strokes?.move(this.cursorWorld)
      return
    }

    if (!press.moved && pointerDistance(point, press.screen) > DRAG_THRESHOLD) {
      press.moved = true
      this.cancelLongPress()
      if (press.mode === 'vertex' && press.wallHit) {
        if (!this.walls.beginVertexDrag(press.wallHit.wallId, press.wallHit.index)) {
          press.mode = 'pan'
        }
      }
      // A press that cannot drag anything pans the map instead.
      if (press.mode === 'wall' || press.mode === 'door' || press.mode === 'lightPlace') {
        press.mode = 'pan'
      }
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

    if (press.mode === 'vertex') {
      this.walls.dragVertexTo(this.cursorWorld, this.camera.scale, event.altKey)
      return
    }

    if (press.mode === 'light' && press.lightId) {
      const target = event.altKey
        ? this.cursorWorld
        : snapPoint(this.cursorWorld, this.gridSpec(), 'cell')
      this.lightDrag = { id: press.lightId, x: target.x, y: target.y }
      this.requestRender()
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
      const pinch = this.pinch
      // Both fingers down and up quickly without moving: the iOS-friendly
      // equivalent of a long-press.
      if (
        !pinch.handled &&
        !pinch.moved &&
        performance.now() - pinch.startedAt <= TWO_FINGER_TAP_MS
      ) {
        pinch.handled = true
        const world = screenToWorld(pinch.midpoint, this.camera)
        this.openContextAt(pinch.midpoint, world)
      }
      pinch.handled = true
      if (this.pointer.size < 2) this.pinch = null
      this.setCursor(this.idleCursor())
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
      this.walls.cancelVertexDrag()
      this.setCursor(this.idleCursor())
      return
    }

    switch (press.mode) {
      case 'draw': {
        const strokes = this.strokeEditor()
        strokes?.setModifiers({ free: event.altKey, invert: event.shiftKey })
        strokes?.commit()
        break
      }
      case 'vertex':
        if (press.moved) this.walls.endVertexDrag()
        break
      case 'wall':
        if (this.isDoubleTap(point) && this.walls.draft) this.walls.finish()
        else this.walls.tap(press.world, this.camera.scale, press.free, press.branch)
        break
      case 'door':
        if (press.doorId) this.toggleDoor(press.doorId)
        break
      case 'light':
        if (press.moved && this.lightDrag && press.lightId) {
          this.options.onLightMove?.(press.lightId, this.lightDrag.x, this.lightDrag.y)
        }
        break
      case 'lightPlace': {
        if (this.selectedLightId) {
          this.selectLight(null)
          break
        }
        const target = press.free ? press.world : snapPoint(press.world, this.gridSpec(), 'cell')
        this.options.onLightPlace?.(target)
        break
      }
      case 'token':
        if (this.drag?.moved) this.finishDrag()
        else {
          this.cancelDrag()
          if (press.tokenId) {
            if (press.additive) this.toggleSelection(press.tokenId)
            else this.applySelection([press.tokenId])
          }
        }
        break
      case 'marquee':
        this.finishMarquee(press)
        break
      case 'tap':
        if (!press.moved && press.tokenId) {
          if (press.additive) this.toggleSelection(press.tokenId)
          else this.applySelection([press.tokenId])
        }
        break
      case 'pan':
        // A pan that never moved is a tap on empty space; two of them fit the map.
        if (!press.moved) {
          if (this.isDoubleTap(point) && this.tool === 'select') this.fit()
          else this.applySelection([])
        }
        break
    }
    this.setCursor(this.idleCursor())
  }

  /** True when this tap closely follows the previous one (and consumes it). */
  private isDoubleTap(point: Vec2): boolean {
    const now = performance.now()
    const last = this.lastTap
    if (
      last &&
      now - last.at <= DOUBLE_TAP_MS &&
      pointerDistance(point, last.screen) <= DOUBLE_TAP_PX
    ) {
      this.lastTap = null
      return true
    }
    this.lastTap = { at: now, screen: point }
    return false
  }

  private finishMarquee(press: Press): void {
    const rect = this.marquee
    this.marquee = null
    if (rect && press.moved) {
      const minX = Math.min(rect.from.x, rect.to.x)
      const maxX = Math.max(rect.from.x, rect.to.x)
      const minY = Math.min(rect.from.y, rect.to.y)
      const maxY = Math.max(rect.from.y, rect.to.y)
      const hit = [...this.tokens.views.values()]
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
  }

  private onPointerCancel(event: PointerEvent): void {
    this.pointer.delete(event.pointerId)
    this.cancelLongPress()
    this.cancelDrag()
    this.walls.cancelVertexDrag()
    this.strokeEditor()?.cancel()
    if (this.pointer.size < 2) this.pinch = null
    this.press = null
    this.marquee = null
    this.setCursor(this.idleCursor())
  }

  /** Leaving the canvas aborts hover, but never an in-flight drag. */
  private onPointerLeave(): void {
    if (this.press || this.drag || this.pointer.size > 0) return
    if (this.hoveredId !== null || this.hoveredDoorId !== null) {
      this.hoveredId = null
      this.hoveredDoorId = null
      this.requestRender()
    }
    if (this.tool === 'wall') this.walls.setHover(null, this.camera.scale)
    this.strokeEditor()?.setHover(null)
    this.setCursor(this.idleCursor())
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
    this.openContextAt(point, screenToWorld(point, this.camera))
  }

  private openContextAt(screen: Vec2, world: Vec2): void {
    if (this.tool === 'wall' && this.isGm) {
      const wall = this.walls.hitTest(world, this.camera.scale)
      if (wall && wall.type !== 'insert') {
        this.walls.selectedId = wall.wallId
        this.syncWalls()
        this.publishWallState()
      }
      this.options.onContext({ tokenId: null, wall, screen, world })
      return
    }
    const hit = this.tokenAt(world)
    if (hit && !this.selection.includes(hit.token.id)) this.applySelection([hit.token.id])
    this.options.onContext({ tokenId: hit?.token.id ?? null, wall: null, screen, world })
  }

  private onKeyDown(event: KeyboardEvent): void {
    if (isEditable(event.target)) return
    this.altHeld = event.altKey
    this.shiftHeld = event.shiftKey
    const key = event.key
    const command = event.metaKey || event.ctrlKey

    if (event.code === 'Space' && !this.spaceHeld) {
      this.spaceHeld = true
      this.setCursor('grab')
      return
    }

    if (this.isGm && command && (key === 'z' || key === 'Z' || key === 'y' || key === 'Y')) {
      event.preventDefault()
      const redo = key === 'y' || key === 'Y' || event.shiftKey
      if (this.tool === 'draw') this.options.onDrawHistory?.(redo ? 'redo' : 'undo')
      else if (this.tool === 'fog') this.options.onFogHistory?.(redo ? 'redo' : 'undo')
      else if (redo) this.walls.redo()
      else this.walls.undo()
      return
    }
    if (command) return

    if (this.tool === 'wall' && this.isGm && this.onWallKey(event)) return
    const strokes = this.strokeEditor()
    if (strokes) {
      strokes.setModifiers({ free: this.altHeld, invert: this.shiftHeld })
      if (key === 'Alt') {
        // Alt alone would focus the browser's menu bar on some systems.
        event.preventDefault()
        return
      }
      if ((key === '[' || key === ']') && strokes.tool === 'circle') {
        strokes.stepRadius(key === ']' ? 1 : -1)
        return
      }
      if (key === 'Escape' && strokes.cancel()) {
        this.press = null
        return
      }
    }
    if (this.tool === 'light' && this.isGm && this.selectedLightId) {
      if (key === 'Delete' || key === 'Backspace') {
        event.preventDefault()
        this.options.onLightRemove?.(this.selectedLightId)
        return
      }
      if (key === 'Escape') {
        this.selectLight(null)
        return
      }
    }

    if (ARROWS[key]) {
      if (this.nudgeSelection(ARROWS[key])) event.preventDefault()
      return
    }
    if (key === 'Escape') {
      if (this.measure || this.tool !== 'select') {
        this.clearMeasure()
        this.changeTool('select')
      } else {
        this.applySelection([])
      }
      return
    }
    if (key === 'Delete' || key === 'Backspace') {
      if (this.isGm && this.selection.length > 0) {
        event.preventDefault()
        this.options.onDeleteSelection?.()
      }
      return
    }
    if (key === 'm' || key === 'M') {
      this.changeTool(this.tool === 'measure' ? 'select' : 'measure')
      return
    }
    if ((key === 'w' || key === 'W') && this.isGm) {
      this.changeTool(this.tool === 'wall' ? 'select' : 'wall')
      return
    }
    if ((key === 'd' || key === 'D') && this.isGm) {
      this.changeTool(this.tool === 'draw' ? 'select' : 'draw')
      return
    }
    if ((key === 'e' || key === 'E') && this.isGm) {
      this.changeTool(this.tool === 'fog' ? 'select' : 'fog')
      return
    }
    if (key === 't' || key === 'T' || key === 'v' || key === 'V') {
      this.changeTool('select')
      return
    }
    if ((key === 'i' || key === 'I') && this.isGm) {
      this.changeTool(this.tool === 'light' ? 'select' : 'light')
      return
    }
    if ((key === 'l' || key === 'L') && this.isGm) {
      this.setPlayerPreview(!this.playerPreview)
      this.options.onPreviewChange?.(this.playerPreview)
      return
    }
    if (key === 'r' || key === 'R') {
      event.preventDefault()
      this.options.onRollShortcut?.()
      return
    }
    if (key === 'g' || key === 'G') {
      this.grid.visible = !this.grid.visible
      this.grid.update(this.scene, this.camera.scale)
      this.drawingLayer.setGridVisible(this.grid.visible)
      this.requestRender()
      return
    }
    if (key === '0' || key === 'f' || key === 'F') {
      this.fit()
      return
    }
    if (key === '+' || key === '=') {
      this.zoomBy(1.2)
      return
    }
    if (key === '-') this.zoomBy(1 / 1.2)
  }

  /** Wall-tool keys. Returns true when the key was handled. */
  private onWallKey(event: KeyboardEvent): boolean {
    const key = event.key
    if (key === 'Enter') {
      event.preventDefault()
      this.walls.finish()
      return true
    }
    if (key === 'Escape') {
      // Draft first, then the selection, then leave the tool.
      if (this.walls.cancel()) return true
      return false
    }
    if (key === 'Backspace' || key === 'Delete') {
      event.preventDefault()
      if (this.walls.draft) this.walls.removeLastPoint()
      else this.walls.deleteSelected()
      return true
    }
    if (key === 'Alt') {
      this.refreshWallHover()
      return true
    }
    return false
  }

  private onKeyUp(event: KeyboardEvent): void {
    this.altHeld = event.altKey
    this.shiftHeld = event.shiftKey
    if (event.code === 'Space') {
      this.spaceHeld = false
      this.setCursor(this.idleCursor())
    }
    if (event.key === 'Alt' && this.tool === 'wall') this.refreshWallHover()
    this.strokeEditor()?.setModifiers({ free: this.altHeld, invert: this.shiftHeld })
  }

  private changeTool(tool: Tool): void {
    this.setTool(tool)
    this.options.onToolChange?.(this.tool)
  }

  private refreshWallHover(): void {
    if (this.cursorWorld) this.walls.setHover(this.cursorWorld, this.camera.scale, this.altHeld)
  }

  private updateHover(point: Vec2): void {
    const world = screenToWorld(point, this.camera)
    this.cursorWorld = world

    if (this.tool === 'wall' && this.isGm) {
      this.walls.setHover(world, this.camera.scale, this.altHeld)
      const hit = this.walls.hitTest(world, this.camera.scale)
      this.setCursor(
        hit && hit.type !== 'segment' && !this.walls.draft && !this.shiftHeld
          ? 'pointer'
          : 'crosshair',
      )
      this.emitReadout(false)
      return
    }

    const strokes = this.strokeEditor()
    if (strokes) {
      strokes.setModifiers({ free: this.altHeld, invert: this.shiftHeld })
      strokes.setHover(world)
      this.setCursor(this.spaceHeld ? 'grab' : 'crosshair')
      this.emitReadout(false)
      return
    }

    const hit = this.tokenAt(world)
    const door = hit ? null : this.doorAt(point)
    const next = hit?.token.id ?? null
    const nextDoor = door?.id ?? null
    if (next !== this.hoveredId || nextDoor !== this.hoveredDoorId) {
      this.hoveredId = next
      this.hoveredDoorId = nextDoor
      this.setCursor(
        hit ? (this.canMove(hit.token) ? 'grab' : 'pointer') : door ? 'pointer' : this.idleCursor(),
      )
      this.requestRender()
    }
    this.emitReadout(false)
  }

  private idleCursor(): string {
    return this.tool === 'select' ? 'grab' : 'crosshair'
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
    const tokens = this.tokens.tokens
    const primary = tokens.get(press.tokenId)
    if (!primary) return

    const ids =
      this.selection.includes(primary.id) && this.selection.length > 1
        ? this.selection.filter((id) => {
            const token = tokens.get(id)
            return token !== undefined && this.canMove(token)
          })
        : [primary.id]
    if (!ids.includes(primary.id)) ids.unshift(primary.id)

    const members: DragMember[] = []
    for (const id of ids) {
      const token = tokens.get(id)
      if (token) members.push({ id, startX: token.x, startY: token.y })
    }
    if (members.length === 0) return

    this.drag = {
      primaryId: primary.id,
      members,
      pointerOffset: { x: primary.x - world.x, y: primary.y - world.y },
      lastPreviewAt: 0,
      moved: false,
    }
    this.setCursor('grabbing')
  }

  private dragTo(world: Vec2): void {
    const drag = this.drag
    if (!drag) return
    const primary = this.tokens.tokens.get(drag.primaryId)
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

    const origin = { x: primary.x, y: primary.y }
    for (const member of drag.members) {
      const view = this.tokens.views.get(member.id)
      if (!view) continue
      const at = this.stopAtWalls(member, origin, { x: deltaX, y: deltaY })
      view.root.position.set(at.x, at.y)
    }

    const now = performance.now()
    if (now - drag.lastPreviewAt > 50) {
      drag.lastPreviewAt = now
      for (const member of drag.members) {
        const view = this.tokens.views.get(member.id)
        if (view) this.options.onPreview?.(member.id, view.root.x, view.root.y)
      }
    }
    this.requestRender()
  }

  /**
   * Where a member of a player's drag may stand on its way to `delta`. The
   * server refuses a move whose straight line from the start crosses a wall
   * that blocks movement; checking the same rule live keeps the token (and the
   * vision it carries) on its side of walls and closed doors for the whole
   * drag, instead of only failing on release. The GM is never blocked.
   */
  private stopAtWalls(member: DragMember, origin: Vec2, delta: Vec2): Vec2 {
    const scene = this.scene
    const start = { x: member.startX, y: member.startY }
    const at = (dx: number, dy: number): Vec2 => ({
      x: clamp(start.x + dx, 0, scene?.width ?? Infinity),
      y: clamp(start.y + dy, 0, scene?.height ?? Infinity),
    })
    const target = at(delta.x, delta.y)
    const walls = this.walls.walls.values()
    if (this.isGm || !firstBlockingWall(start, target, walls)) return target

    // Walk the line in half-cell steps and stop at the last cell before the wall.
    const grid = this.gridSpec()
    const steps = Math.ceil(Math.hypot(delta.x, delta.y) / (cellPitch(grid) / 2))
    let best = start
    for (let step = 1; step < steps; step++) {
      const t = step / steps
      const snapped = snapPoint(
        { x: origin.x + delta.x * t, y: origin.y + delta.y * t },
        grid,
        'cell',
      )
      const next = at(snapped.x - origin.x, snapped.y - origin.y)
      if (firstBlockingWall(start, next, this.walls.walls.values())) break
      best = next
    }
    return best
  }

  /**
   * Arrow keys: every selected token the viewer may move steps one cell. The
   * next press starts from where the last one put the token, so holding the
   * key walks it before the server answers; walls stop players as in a drag.
   */
  private nudgeSelection(direction: Vec2): boolean {
    if (this.tool !== 'select' || this.drag || this.press) return false
    const grid = this.gridSpec()
    const moves: MoveIntent[] = []
    let movable = false
    for (const id of this.selection) {
      const token = this.tokens.tokens.get(id)
      const view = this.tokens.views.get(id)
      if (!token || !view || !this.canMove(token)) continue
      movable = true
      const from = { x: view.root.x, y: view.root.y }
      const target = this.arrowTarget(from, direction, grid)
      const at = this.stopAtWalls({ id, startX: from.x, startY: from.y }, from, {
        x: target.x - from.x,
        y: target.y - from.y,
      })
      if (Math.abs(at.x - from.x) < 0.5 && Math.abs(at.y - from.y) < 0.5) continue
      view.root.position.set(at.x, at.y)
      moves.push({ id, x: at.x, y: at.y })
    }
    if (moves.length > 0) {
      this.options.onMove(moves)
      this.requestRender()
    }
    return movable
  }

  /** The centre of the next cell from `from` in an arrow's direction. */
  private arrowTarget(from: Vec2, direction: Vec2, grid: GridSpec): Vec2 {
    if (grid.type !== 'hex') {
      const step = Math.max(grid.size, 1)
      return snapPoint(
        { x: from.x + direction.x * step, y: from.y + direction.y * step },
        grid,
        'cell',
      )
    }
    // Hexes have straight neighbours along one axis only (x for pointy-top,
    // y for flat-top). Across the rows the step zigzags by row parity, so
    // holding the key keeps the token in the same column.
    const flat = grid.orientation === 'flat'
    const along = flat ? direction.y : direction.x
    const across = flat ? direction.x : direction.y
    let alongStep = along * grid.size * HEX_WIDTH
    let acrossStep = 0
    if (across !== 0) {
      const { row } = worldToHex(from, grid)
      const side = ((row % 2) + 2) % 2 === 0 ? -1 : 1
      alongStep = (side * grid.size * HEX_WIDTH) / 2
      acrossStep = across * grid.size * 1.5
    }
    const step = flat ? { x: acrossStep, y: alongStep } : { x: alongStep, y: acrossStep }
    return snapPoint({ x: from.x + step.x, y: from.y + step.y }, grid, 'cell')
  }

  private finishDrag(): void {
    const drag = this.drag
    this.drag = null
    if (!drag) return

    const moves: MoveIntent[] = []
    for (const member of drag.members) {
      const view = this.tokens.views.get(member.id)
      if (!view) continue
      const x = view.root.x
      const y = view.root.y
      if (Math.abs(x - member.startX) < 0.5 && Math.abs(y - member.startY) < 0.5) continue
      moves.push({ id: member.id, x, y })
    }
    if (moves.length > 0) this.options.onMove(moves)
  }

  private cancelDrag(): void {
    const drag = this.drag
    this.drag = null
    if (!drag) return
    for (const member of drag.members) {
      const view = this.tokens.views.get(member.id)
      if (view) view.root.position.set(member.startX, member.startY)
    }
    this.requestRender()
  }

  /* ------------------------------- selection ------------------------------- */

  private applySelection(ids: string[]): void {
    const unique = [...new Set(ids)].filter((id) => this.tokens.tokens.has(id))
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
      this.openContextAt(press.screen, press.world)
      navigator.vibrate?.(8)
    }, LONG_PRESS_MS)
  }

  private cancelLongPress(): void {
    if (this.longPressTimer !== null) {
      clearTimeout(this.longPressTimer)
      this.longPressTimer = null
    }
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
    return {
      from: { ...this.measure.from },
      to: { ...this.measure.to },
      feet: feetBetween(this.measure.from, this.measure.to, grid),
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

  /* ------------------------------- context lost ---------------------------- */

  private onContextLost = (event: Event): void => {
    event.preventDefault()
    this.contextLost = true
    this.options.onContextLost?.(true)
  }

  private onContextRestored = (): void => {
    this.contextLost = false
    this.tokens.reloadArt()
    this.map.reload()
    this.lighting.resetGpu()
    this.options.onContextLost?.(false)
    this.requestRender()
  }
}
