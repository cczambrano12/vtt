import type { Point } from '@vtt/shared'
import { Application, Container, Graphics, Text } from 'pixi.js'
import { fitCamera, type Camera } from './coords'
import { attachPointerControls } from './input'

export const WORLD = { width: 3000, height: 2000, cell: 100 }

export type SceneCallbacks = {
  onCamera?: (camera: Camera) => void
  onCursor?: (world: Point | null) => void
}

type DemoToken = {
  id: string
  name: string
  x: number
  y: number
  radius: number
  color: number
  ink: string
  view: Container
}

const INITIAL_TOKENS: Omit<DemoToken, 'view'>[] = [
  { id: 'tok_ara', name: 'ARA', x: 760, y: 600, radius: 42, color: 0xb3261e, ink: '#ffe9e7' },
  { id: 'tok_bram', name: 'BRAM', x: 1980, y: 610, radius: 42, color: 0x1f6b4a, ink: '#dff7ea' },
  { id: 'tok_gob', name: 'GOB', x: 1040, y: 1480, radius: 36, color: 0xb8892b, ink: '#241a08' },
]

/**
 * Phase 0 demo scene: a board, a grid, three draggable tokens, pan/zoom/pinch.
 * Phase 3 replaces the demo content with the real scene + token store.
 */
export class TableScene {
  private readonly world = new Container()
  private readonly gridMinor = new Graphics()
  private readonly gridMajor = new Graphics()
  private readonly tokens: DemoToken[] = []
  private camera: Camera = { x: 0, y: 0, scale: 1 }
  private dragging: DemoToken | null = null
  private detach: (() => void) | null = null

  constructor(
    private readonly app: Application,
    private readonly callbacks: SceneCallbacks = {},
  ) {}

  start(): void {
    this.app.stage.addChild(this.world)
    this.world.addChild(this.drawBoard())
    this.world.addChild(this.gridMajor, this.gridMinor)

    for (const token of INITIAL_TOKENS) this.addToken(token)

    this.camera = fitCamera(
      this.app.screen.width,
      this.app.screen.height,
      WORLD.width,
      WORLD.height,
    )
    this.applyCamera()

    this.detach = attachPointerControls({
      canvas: this.app.canvas,
      getCamera: () => this.camera,
      setCamera: (camera) => {
        this.camera = camera
        this.applyCamera()
      },
      onGrab: (world) => this.grab(world),
      onDrag: (world) => this.drag(world),
      onRelease: () => {
        this.dragging = null
        if (this.app.canvas) this.app.canvas.style.cursor = 'grab'
      },
      onHover: (world) => this.callbacks.onCursor?.(world),
      onDoubleTap: () => {
        this.camera = fitCamera(
          this.app.screen.width,
          this.app.screen.height,
          WORLD.width,
          WORLD.height,
        )
        this.applyCamera()
      },
    })
  }

  destroy(): void {
    this.detach?.()
    this.detach = null
    this.tokens.length = 0
    this.dragging = null
    this.world.parent?.removeChild(this.world)
    this.world.destroy({ children: true })
  }

  private applyCamera(): void {
    this.world.position.set(this.camera.x, this.camera.y)
    this.world.scale.set(this.camera.scale)
    this.drawGrid()
    this.callbacks.onCamera?.({ ...this.camera })
  }

  private drawBoard(): Graphics {
    const g = new Graphics()
    g.rect(0, 0, WORLD.width, WORLD.height).fill({ color: 0x14141c })
    g.rect(0, 0, WORLD.width, WORLD.height).stroke({ width: 6, color: 0x2b2b38 })

    const rooms: [number, number, number, number][] = [
      [300, 300, 900, 600],
      [1500, 250, 1000, 700],
      [560, 1250, 980, 480],
    ]
    for (const [x, y, width, height] of rooms) {
      g.rect(x, y, width, height).fill({ color: 0x191a24 }).stroke({ width: 3, color: 0x333344 })
    }
    return g
  }

  private drawGrid(): void {
    const scale = this.camera.scale
    const lineWidth = Math.max(0.75 / scale, 0.25)

    const minor = this.gridMinor
    minor.clear()
    for (let x = 0; x <= WORLD.width; x += WORLD.cell) {
      minor.moveTo(x, 0).lineTo(x, WORLD.height)
    }
    for (let y = 0; y <= WORLD.height; y += WORLD.cell) {
      minor.moveTo(0, y).lineTo(WORLD.width, y)
    }
    minor.stroke({ width: lineWidth, color: 0x242432, alpha: 0.8 })

    const major = this.gridMajor
    major.clear()
    for (let x = 0; x <= WORLD.width; x += WORLD.cell * 5) {
      major.moveTo(x, 0).lineTo(x, WORLD.height)
    }
    for (let y = 0; y <= WORLD.height; y += WORLD.cell * 5) {
      major.moveTo(0, y).lineTo(WORLD.width, y)
    }
    major.stroke({ width: lineWidth * 1.6, color: 0x33334a, alpha: 0.95 })
  }

  private addToken(token: Omit<DemoToken, 'view'>): void {
    const view = new Container()
    const radius = token.radius

    const shadow = new Graphics().circle(0, 6, radius + 2).fill({ color: 0x000000, alpha: 0.35 })

    const disc = new Graphics()
      .circle(0, 0, radius)
      .fill({ color: token.color })
      .stroke({ width: 3, color: 0xf2f2f8, alpha: 0.22 })

    const label = new Text({
      text: token.name,
      style: {
        fontFamily: 'ui-sans-serif, system-ui, -apple-system, sans-serif',
        fontSize: Math.round(radius * 0.62),
        fontWeight: '700',
        letterSpacing: 1,
        fill: token.ink,
      },
    })
    label.anchor.set(0.5)

    view.addChild(shadow, disc, label)
    view.position.set(token.x, token.y)
    this.world.addChild(view)

    this.tokens.push({ ...token, view })
  }

  private grab(world: Point): boolean {
    const minHit = 24 / this.camera.scale
    for (let i = this.tokens.length - 1; i >= 0; i--) {
      const token = this.tokens[i]
      if (!token) continue
      const distance = Math.hypot(world.x - token.x, world.y - token.y)
      if (distance <= Math.max(token.radius, minHit)) {
        this.dragging = token
        this.world.addChild(token.view) // raise to top
        return true
      }
    }
    this.dragging = null
    return false
  }

  private drag(world: Point): void {
    const token = this.dragging
    if (!token) return
    token.x = Math.min(WORLD.width, Math.max(0, world.x))
    token.y = Math.min(WORLD.height, Math.max(0, world.y))
    token.view.position.set(token.x, token.y)
  }
}
