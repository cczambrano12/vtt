import { MAX_SCALE, MIN_SCALE, screenToWorld, zoomAt, type Camera, type Vec2 } from './coords'

export type PointerControlsOptions = {
  canvas: HTMLCanvasElement
  getCamera: () => Camera
  setCamera: (camera: Camera) => void
  /** Return true when a draggable object was grabbed at this world point. */
  onGrab?: (world: Vec2) => boolean
  onDrag?: (world: Vec2) => void
  onRelease?: () => void
  onHover?: (world: Vec2 | null) => void
  onDoubleTap?: () => void
}

type Mode = 'idle' | 'pan' | 'token' | 'pinch'

const clampScale = (value: number) => Math.min(MAX_SCALE, Math.max(MIN_SCALE, value))
const mid = (a: Vec2, b: Vec2): Vec2 => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 })
const dist = (a: Vec2, b: Vec2) => Math.hypot(a.x - b.x, a.y - b.y)

/**
 * One pointer-based input path for mouse, trackpad, pen and touch.
 * Pan/zoom/pinch live here; object dragging is delegated to the scene.
 */
export function attachPointerControls(options: PointerControlsOptions): () => void {
  const { canvas } = options

  const pointers = new Map<number, Vec2>()
  let mode: Mode = 'idle'
  let panOrigin: Vec2 = { x: 0, y: 0 }
  let panCamera: Camera | null = null
  let pinch: { dist: number; mid: Vec2; camera: Camera } | null = null
  let tap: { at: number; point: Vec2; moved: boolean } | null = null
  let lastTapAt = 0
  let lastTapPoint: Vec2 = { x: 0, y: 0 }

  const localPoint = (event: PointerEvent | WheelEvent): Vec2 => {
    const rect = canvas.getBoundingClientRect()
    return { x: event.clientX - rect.left, y: event.clientY - rect.top }
  }

  const onPointerDown = (event: PointerEvent) => {
    const point = localPoint(event)
    try {
      canvas.setPointerCapture(event.pointerId)
    } catch {
      /* some browsers throw if the pointer is already gone */
    }
    pointers.set(event.pointerId, point)

    if (pointers.size === 2) {
      if (mode === 'token') options.onRelease?.()
      const [a, b] = [...pointers.values()]
      if (!a || !b) return
      pinch = {
        dist: Math.max(1, dist(a, b)),
        mid: mid(a, b),
        camera: { ...options.getCamera() },
      }
      mode = 'pinch'
      canvas.style.cursor = 'grabbing'
      return
    }
    if (pointers.size > 2) return

    tap = { at: performance.now(), point, moved: false }
    panOrigin = point
    const world = screenToWorld(point, options.getCamera())

    if (options.onGrab?.(world)) {
      mode = 'token'
    } else {
      mode = 'pan'
      panCamera = { ...options.getCamera() }
    }
    canvas.style.cursor = 'grabbing'
  }

  const onPointerMove = (event: PointerEvent) => {
    const point = localPoint(event)
    const known = pointers.has(event.pointerId)

    if (!known) {
      options.onHover?.(screenToWorld(point, options.getCamera()))
      return
    }

    pointers.set(event.pointerId, point)
    if (tap && dist(point, tap.point) > 6) tap.moved = true

    if (mode === 'pinch' && pinch && pointers.size >= 2) {
      const [a, b] = [...pointers.values()]
      if (!a || !b) return
      const scale = clampScale(pinch.camera.scale * (dist(a, b) / pinch.dist))
      const anchor = screenToWorld(pinch.mid, pinch.camera)
      const centre = mid(a, b)
      options.setCamera({
        scale,
        x: centre.x - anchor.x * scale,
        y: centre.y - anchor.y * scale,
      })
      return
    }

    if (mode === 'token') {
      options.onDrag?.(screenToWorld(point, options.getCamera()))
      return
    }

    if (mode === 'pan' && panCamera) {
      options.setCamera({
        scale: panCamera.scale,
        x: panCamera.x + (point.x - panOrigin.x),
        y: panCamera.y + (point.y - panOrigin.y),
      })
    }
  }

  const endPointer = (event: PointerEvent) => {
    pointers.delete(event.pointerId)
    const wasToken = mode === 'token'
    if (wasToken) options.onRelease?.()

    if (pointers.size === 0) {
      const now = performance.now()
      const tapPoint = tap?.point
      const isTap = tap !== null && !tap.moved && now - tap.at < 260
      if (
        isTap &&
        tapPoint &&
        !wasToken &&
        mode !== 'pinch' &&
        now - lastTapAt < 320 &&
        dist(tapPoint, lastTapPoint) < 40
      ) {
        lastTapAt = 0
        options.onDoubleTap?.()
      } else if (isTap && tapPoint) {
        lastTapAt = now
        lastTapPoint = tapPoint
      }
      mode = 'idle'
      pinch = null
      panCamera = null
      tap = null
      canvas.style.cursor = 'grab'
      options.onHover?.(screenToWorld(localPoint(event), options.getCamera()))
      return
    }

    if (mode === 'pinch' && pointers.size < 2) {
      mode = 'idle'
      pinch = null
      panCamera = null
    }
  }

  const onPointerCancel = (event: PointerEvent) => {
    if (mode === 'token') options.onRelease?.()
    pointers.delete(event.pointerId)
    mode = 'idle'
    pinch = null
    panCamera = null
    tap = null
    canvas.style.cursor = 'grab'
  }

  const onWheel = (event: WheelEvent) => {
    event.preventDefault()
    const point = localPoint(event)
    const intensity = event.ctrlKey ? 0.01 : 0.0015
    options.setCamera(zoomAt(options.getCamera(), point, Math.exp(-event.deltaY * intensity)))
  }

  const onPointerLeave = (event: PointerEvent) => {
    if (!pointers.has(event.pointerId)) options.onHover?.(null)
  }

  canvas.style.touchAction = 'none'
  canvas.style.cursor = 'grab'
  canvas.addEventListener('pointerdown', onPointerDown)
  canvas.addEventListener('pointermove', onPointerMove)
  canvas.addEventListener('pointerup', endPointer)
  canvas.addEventListener('pointercancel', onPointerCancel)
  canvas.addEventListener('pointerleave', onPointerLeave)
  canvas.addEventListener('wheel', onWheel, { passive: false })

  // Prevent iOS double-tap zoom and the context menu on long press.
  const prevent = (event: Event) => event.preventDefault()
  canvas.addEventListener('dblclick', prevent)

  return () => {
    canvas.removeEventListener('pointerdown', onPointerDown)
    canvas.removeEventListener('pointermove', onPointerMove)
    canvas.removeEventListener('pointerup', endPointer)
    canvas.removeEventListener('pointercancel', onPointerCancel)
    canvas.removeEventListener('pointerleave', onPointerLeave)
    canvas.removeEventListener('wheel', onWheel)
    canvas.removeEventListener('dblclick', prevent)
    pointers.clear()
  }
}
