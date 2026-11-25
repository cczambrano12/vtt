import type { DiceTheme, RollResult } from '@vtt/shared'
import {
  AmbientLight,
  CanvasTexture,
  CircleGeometry,
  DirectionalLight,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  PerspectiveCamera,
  Quaternion,
  Scene,
  SRGBColorSpace,
  Vector3,
  WebGLRenderer,
} from 'three'
import { dieModel, faceFor, settleQuaternion, visualDice, type VisualDie } from './geometry'

/**
 * The 3D dice tray. Loaded on the first roll (its own chunk with three.js),
 * drawn on its own canvas above the map, and torn down a moment after the
 * dice settle: a second WebGL context is only worth holding for a roll.
 *
 * Nothing here decides a number. Each die tumbles along a cosmetic path and
 * its rotation is constructed to land exactly on the face the server rolled.
 */

type Flying = {
  mesh: Mesh
  shadow: Mesh
  from: Vector3
  to: Vector3
  axis: Vector3
  spin: number
  settle: Quaternion
  start: number
  duration: number
  done: boolean
}

type Batch = { dice: Flying[]; resolve: () => void; settled: boolean }

const TUMBLE_MS = 1300
const STAGGER_MS = 70
const HOLD_MS = 1600
const FADE_MS = 300
const DIE_SCALE = 0.62
const REST_Z = 0.62

const easeOut = (t: number) => 1 - Math.pow(1 - t, 3)

export class DiceOverlay {
  private readonly canvas: HTMLCanvasElement
  private readonly renderer: WebGLRenderer
  private readonly scene = new Scene()
  private readonly camera = new PerspectiveCamera(32, 1, 1, 100)
  private readonly textures = new Map<string, CanvasTexture>()
  private readonly materials = new Map<string, MeshStandardMaterial>()
  private readonly shadowMaterial = new MeshBasicMaterial({
    color: 0x000000,
    transparent: true,
    opacity: 0.35,
    depthWrite: false,
  })
  private readonly shadowGeometry = new CircleGeometry(0.75, 24)
  private batches: Batch[] = []
  private frame = 0
  private idleTimer: ReturnType<typeof setTimeout> | null = null
  private disposed = false
  private resizeObserver: ResizeObserver

  constructor(
    private readonly host: HTMLElement,
    private readonly onIdle: () => void,
  ) {
    this.canvas = document.createElement('canvas')
    this.canvas.className = 'dice-overlay'
    this.canvas.setAttribute('aria-hidden', 'true')
    host.appendChild(this.canvas)
    this.renderer = new WebGLRenderer({ canvas: this.canvas, alpha: true, antialias: true })
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
    this.renderer.outputColorSpace = SRGBColorSpace
    this.camera.position.set(0, 0, 20)
    this.camera.lookAt(0, 0, 0)
    this.scene.add(new AmbientLight(0xffffff, 1.4))
    const sun = new DirectionalLight(0xffffff, 2.2)
    sun.position.set(-4, 6, 12)
    this.scene.add(sun)
    this.resizeObserver = new ResizeObserver(() => this.resize())
    this.resizeObserver.observe(host)
    this.resize()
  }

  /** Visible half-extents of the table plane (z = 0) in scene units. */
  private extents(): { x: number; y: number } {
    const y = Math.tan((this.camera.fov * Math.PI) / 360) * this.camera.position.z
    return { x: y * this.camera.aspect, y }
  }

  private resize(): void {
    const width = Math.max(1, this.host.clientWidth)
    const height = Math.max(1, this.host.clientHeight)
    this.renderer.setSize(width, height, false)
    this.canvas.style.width = `${width}px`
    this.canvas.style.height = `${height}px`
    this.camera.aspect = width / height
    this.camera.updateProjectionMatrix()
  }

  /** Throws the roll's dice; resolves when they have all settled. */
  play(roll: RollResult, theme: DiceTheme): Promise<void> {
    if (this.disposed) return Promise.resolve()
    if (this.idleTimer) clearTimeout(this.idleTimer)
    this.idleTimer = null
    this.canvas.classList.remove('fading')

    // A new throw clears dice that already settled, so the tray never piles up.
    for (const batch of this.batches.filter((entry) => entry.settled)) this.remove(batch)
    this.batches = this.batches.filter((entry) => !entry.settled)

    const visuals = visualDice(roll.dice)
    if (visuals.length === 0) return Promise.resolve()

    return new Promise((resolve) => {
      const now = performance.now()
      const { x: halfX, y: halfY } = this.extents()
      const perRow = Math.max(1, Math.min(8, Math.floor((halfX * 1.6) / 1.7)))
      const rows = Math.ceil(visuals.length / perRow)
      // Concurrent rolls stack their rows so dice do not land on each other.
      const offset = this.batches.reduce(
        (sum, batch) => sum + Math.ceil(batch.dice.length / perRow),
        0,
      )
      const fromLeft = Math.random() < 0.5

      const dice = visuals.map((visual, index) => {
        const row = Math.floor(index / perRow) + offset
        const column = index % perRow
        const inRow = Math.min(perRow, visuals.length - Math.floor(index / perRow) * perRow)
        const to = new Vector3(
          (column - (inRow - 1) / 2) * 1.7 + (Math.random() - 0.5) * 0.4,
          -halfY * 0.25 - (row - (rows - 1) / 2) * 1.7 + (Math.random() - 0.5) * 0.4,
          REST_Z,
        )
        const from = new Vector3(
          (fromLeft ? -1 : 1) * (halfX + 2),
          -halfY + Math.random() * halfY,
          REST_Z,
        )
        return this.spawn(visual, theme, from, to, now + index * STAGGER_MS)
      })
      this.batches.push({ dice, resolve, settled: false })
      this.loop()
    })
  }

  private spawn(
    visual: VisualDie,
    theme: DiceTheme,
    from: Vector3,
    to: Vector3,
    start: number,
  ): Flying {
    const model = dieModel(visual.shape)
    const materials = model.faces.map((face) =>
      this.material(theme, visual.label(face.value), visual.dropped),
    )
    const mesh = new Mesh(model.geometry, materials)
    mesh.scale.setScalar(DIE_SCALE * (visual.shape === 4 ? 1.15 : 1))
    const settle = settleQuaternion(model.faces[faceFor(model, visual.value)]!)
    // A little turn about the view axis keeps a row of dice from looking stamped.
    settle.premultiply(
      new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), (Math.random() - 0.5) * 0.5),
    )
    const shadow = new Mesh(this.shadowGeometry, this.shadowMaterial)
    shadow.position.set(from.x, from.y, 0.01)
    this.scene.add(shadow, mesh)
    return {
      mesh,
      shadow,
      from,
      to,
      axis: new Vector3(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).normalize(),
      spin: Math.PI * (4 + Math.random() * 4),
      settle,
      start,
      duration: TUMBLE_MS * (0.9 + Math.random() * 0.2),
      done: false,
    }
  }

  private loop = (): void => {
    if (this.disposed || this.frame) return
    this.frame = requestAnimationFrame(() => {
      this.frame = 0
      this.step(performance.now())
    })
  }

  private step(now: number): void {
    let moving = false
    for (const batch of this.batches) {
      for (const die of batch.dice) {
        const t = Math.min(1, Math.max(0, (now - die.start) / die.duration))
        const eased = easeOut(t)
        die.mesh.position.lerpVectors(die.from, die.to, eased)
        // Two shrinking bounces toward the camera.
        die.mesh.position.z =
          REST_Z + Math.abs(Math.sin(t * Math.PI * 2.5)) * Math.pow(1 - t, 2) * 3
        // Spin decays to nothing exactly when the die arrives, so t = 1 is the settle pose.
        const spin = new Quaternion().setFromAxisAngle(die.axis, die.spin * (1 - eased))
        die.mesh.quaternion.copy(die.settle).multiply(spin)
        die.shadow.position.set(die.mesh.position.x, die.mesh.position.y, 0.01)
        die.shadow.scale.setScalar(1 / (1 + (die.mesh.position.z - REST_Z) * 0.35))
        die.done = t >= 1
        if (!die.done) moving = true
      }
      if (!batch.settled && batch.dice.every((die) => die.done)) {
        batch.settled = true
        batch.resolve()
      }
    }
    this.renderer.render(this.scene, this.camera)
    if (moving) this.loop()
    else this.scheduleIdle()
  }

  private scheduleIdle(): void {
    if (this.idleTimer) return
    this.idleTimer = setTimeout(() => {
      this.canvas.classList.add('fading')
      this.idleTimer = setTimeout(() => this.onIdle(), FADE_MS)
    }, HOLD_MS)
  }

  private material(theme: DiceTheme, label: string, dropped: boolean): MeshStandardMaterial {
    const key = `${theme.id}|${label}|${dropped ? 1 : 0}`
    const cached = this.materials.get(key)
    if (cached) return cached
    const material = new MeshStandardMaterial({
      map: this.texture(theme, label),
      roughness: 0.45,
      metalness: 0.1,
      transparent: dropped,
      opacity: dropped ? 0.45 : 1,
    })
    this.materials.set(key, material)
    return material
  }

  private texture(theme: DiceTheme, label: string): CanvasTexture {
    const key = `${theme.id}|${label}`
    const cached = this.textures.get(key)
    if (cached) return cached
    const size = 128
    const canvas = document.createElement('canvas')
    canvas.width = size
    canvas.height = size
    const context = canvas.getContext('2d')!
    context.fillStyle = theme.color
    context.fillRect(0, 0, size, size)
    context.fillStyle = theme.textColor
    context.textAlign = 'center'
    context.textBaseline = 'middle'
    const fontSize = label.length > 2 ? 34 : label.length > 1 ? 44 : 54
    context.font = `700 ${fontSize}px ui-sans-serif, system-ui, sans-serif`
    context.fillText(label, size / 2, size / 2 + 2)
    // 6 and 9 look alike upside down; underline them like real dice.
    if (label === '6' || label === '9') {
      context.fillRect(size / 2 - 12, size / 2 + 26, 24, 4)
    }
    const texture = new CanvasTexture(canvas)
    texture.colorSpace = SRGBColorSpace
    texture.anisotropy = 4
    this.textures.set(key, texture)
    return texture
  }

  private remove(batch: Batch): void {
    for (const die of batch.dice) {
      this.scene.remove(die.mesh, die.shadow)
    }
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    if (this.frame) cancelAnimationFrame(this.frame)
    if (this.idleTimer) clearTimeout(this.idleTimer)
    this.resizeObserver.disconnect()
    for (const batch of this.batches) {
      if (!batch.settled) batch.resolve()
    }
    for (const material of this.materials.values()) material.dispose()
    for (const texture of this.textures.values()) texture.dispose()
    this.shadowMaterial.dispose()
    this.shadowGeometry.dispose()
    // Shared dice geometry stays cached for the next roll; the context goes.
    this.renderer.dispose()
    this.renderer.forceContextLoss()
    this.canvas.remove()
  }
}
