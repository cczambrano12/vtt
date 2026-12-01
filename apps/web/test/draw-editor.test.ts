import type { DrawShape, IntentPayloadMap } from '@vtt/shared'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { emitStrokeSettled, onStrokeSettled } from '../src/table/draw/bus'
import { DrawEditor } from '../src/table/draw/editor'
import { floorGridLines, paintOrder } from '../src/table/draw/geometry'

const grid = { type: 'square' as const, size: 100, offsetX: 0, offsetY: 0 }
const plain = { free: false, invert: false }

function harness() {
  const sent: IntentPayloadMap['map:draw'][] = []
  let online = true
  let changes = 0
  const editor = new DrawEditor({
    send: (stroke) => {
      if (online) sent.push(stroke)
      return online
    },
    onChange: () => {
      changes += 1
    },
  })
  editor.setScene(grid, 1000, 800)
  return {
    editor,
    sent,
    changes: () => changes,
    goOffline: () => {
      online = false
    },
    stroke: (from: [number, number], to: [number, number] = from) => {
      editor.begin({ x: from[0], y: from[1] })
      editor.move({ x: to[0], y: to[1] })
      return editor.commit()
    },
  }
}

const rect = (x: number, y: number, w: number, h: number): DrawShape => ({
  type: 'rect',
  x,
  y,
  w,
  h,
})

describe('DrawEditor', () => {
  let h: ReturnType<typeof harness>
  beforeEach(() => {
    vi.useFakeTimers()
    h = harness()
  })
  afterEach(() => {
    h.editor.destroy()
    vi.useRealTimers()
  })

  it('sends one cell for a click and whole cells for a drag', () => {
    expect(h.stroke([150, 250])).toBe(true)
    expect(h.stroke([350, 250], [120, 410])).toBe(true)
    expect(h.sent.map(({ mode, shape }) => ({ mode, shape }))).toEqual([
      { mode: 'carve', shape: rect(100, 200, 100, 100) },
      { mode: 'carve', shape: rect(100, 200, 300, 300) },
    ])
    expect(h.sent[0]!.requestId).not.toBe(h.sent[1]!.requestId)
  })

  it('ignores the grid while Alt is held', () => {
    h.editor.setModifiers({ free: true, invert: false })
    h.stroke([10, 20], [37, 95])
    expect(h.sent[0]!.shape).toEqual(rect(10, 20, 27, 75))
    // A free click has no area.
    expect(h.stroke([10, 20])).toBe(false)
    expect(h.sent).toHaveLength(1)
  })

  it('inverts the mode while Shift is held, whichever mode is set', () => {
    h.editor.setModifiers({ free: false, invert: true })
    h.stroke([50, 50])
    h.editor.setMode('fill')
    h.stroke([50, 50])
    h.editor.setModifiers(plain)
    h.stroke([50, 50])
    expect(h.sent.map((stroke) => stroke.mode)).toEqual(['fill', 'carve', 'fill'])
    expect(h.editor.state()).toEqual({ mode: 'fill' })
  })

  it('keeps strokes on the canvas and sends nothing outside it', () => {
    h.stroke([-250, 650], [150, 2000])
    expect(h.sent[0]!.shape).toEqual(rect(0, 600, 200, 200))
    expect(h.stroke([-50, 50])).toBe(false)
    expect(h.stroke([1000, 50])).toBe(false)
    expect(h.sent).toHaveLength(1)
  })

  it('shows a stroke while it is drawn and until the server answers', () => {
    h.editor.begin({ x: 50, y: 50 })
    h.editor.move({ x: 150, y: 50 })
    expect(h.editor.ghosts()).toEqual([
      { mode: 'carve', shape: rect(0, 0, 200, 100), state: 'drawing' },
    ])
    h.editor.commit()
    expect(h.editor.ghosts()).toMatchObject([{ state: 'pending' }])
    h.editor.settle('someone-else')
    expect(h.editor.ghosts()).toHaveLength(1)
    const before = h.changes()
    h.editor.settle(h.sent[0]!.requestId)
    expect(h.editor.ghosts()).toEqual([])
    expect(h.changes()).toBe(before + 1)
  })

  it('settles only the stroke that was answered, or all of them at once', () => {
    h.stroke([50, 50])
    h.stroke([250, 50])
    h.stroke([450, 50])
    h.editor.settle(h.sent[1]!.requestId)
    expect(h.editor.ghosts().map((ghost) => ghost.shape)).toEqual([
      rect(0, 0, 100, 100),
      rect(400, 0, 100, 100),
    ])
    h.editor.settleAll()
    expect(h.editor.ghosts()).toEqual([])
  })

  it('gives up on a preview nobody answers', () => {
    h.stroke([50, 50])
    vi.advanceTimersByTime(4000)
    expect(h.editor.ghosts()).toHaveLength(1)
    vi.advanceTimersByTime(1500)
    expect(h.editor.ghosts()).toEqual([])
  })

  it('leaves no preview behind when offline', () => {
    h.goOffline()
    expect(h.stroke([50, 50])).toBe(false)
    expect(h.editor.ghosts()).toEqual([])
  })

  it('cancels a stroke without sending it', () => {
    expect(h.editor.cancel()).toBe(false)
    h.editor.begin({ x: 50, y: 50 })
    expect(h.editor.drawing).toBe(true)
    expect(h.editor.cancel()).toBe(true)
    expect(h.editor.drawing).toBe(false)
    expect(h.editor.commit()).toBe(false)
    expect(h.sent).toEqual([])
  })

  it('outlines the cell under the pointer', () => {
    h.editor.setHover({ x: 250, y: 50 })
    expect(h.editor.ghosts()).toEqual([
      { mode: 'carve', shape: rect(200, 0, 100, 100), state: 'hover' },
    ])
    h.editor.setHover({ x: -5, y: 50 })
    expect(h.editor.ghosts()).toEqual([])
    h.editor.setHover(null)
    expect(h.editor.ghosts()).toEqual([])
  })
})

describe('stroke bus', () => {
  it('delivers answers until unsubscribed', () => {
    const seen: (string | null)[] = []
    const off = onStrokeSettled((id) => seen.push(id))
    emitStrokeSettled('a')
    emitStrokeSettled(null)
    off()
    emitStrokeSettled('b')
    expect(seen).toEqual(['a', null])
  })
})

type Ring = [number, number][]
const square = (x: number, y: number, size: number): Ring => [
  [x, y],
  [x + size, y],
  [x + size, y + size],
  [x, y + size],
]
const hole = (ring: Ring): Ring => [...ring].reverse()

describe('paintOrder', () => {
  it('paints nested rings from the outside in, alternating floor and rock', () => {
    const rings = [square(200, 200, 100), hole(square(100, 100, 300)), square(0, 0, 500)]
    expect(paintOrder(rings).map((ring) => ring.floor)).toEqual([true, false, true])
    expect(paintOrder(rings)[0]!.points).toEqual([0, 0, 500, 0, 500, 500, 0, 500])
  })
})

describe('floorGridLines', () => {
  const total = (lines: ReturnType<typeof floorGridLines>) =>
    lines.reduce((sum, line) => sum + Math.hypot(line.x2 - line.x1, line.y2 - line.y1), 0)

  it('draws only the lines inside a room', () => {
    const lines = floorGridLines([square(100, 100, 300)], grid, 1000, 1000)
    const inner = lines.filter((line) => line.x1 === line.x2 && line.x1 > 100)
    expect(inner).toEqual([
      { x1: 200, y1: 100, x2: 200, y2: 400 },
      { x1: 300, y1: 100, x2: 300, y2: 400 },
    ])
    for (const line of lines) {
      expect(Math.min(line.x1, line.y1)).toBeGreaterThanOrEqual(100)
      expect(Math.max(line.x2, line.y2)).toBeLessThanOrEqual(400)
    }
  })

  it('breaks at a column', () => {
    const lines = floorGridLines([square(0, 0, 500), hole(square(150, 150, 100))], grid, 500, 500)
    expect(lines.filter((line) => line.x1 === 200 && line.x2 === 200)).toEqual([
      { x1: 200, y1: 0, x2: 200, y2: 150 },
      { x1: 200, y1: 250, x2: 200, y2: 500 },
    ])
  })

  it('follows the grid offset and curved walls', () => {
    const circle = Array.from({ length: 64 }, (_, i): [number, number] => {
      const angle = (i / 64) * Math.PI * 2
      return [500 + 200 * Math.cos(angle), 500 + 200 * Math.sin(angle)]
    })
    const shifted = { ...grid, offsetX: 50, offsetY: 50 }
    const lines = floorGridLines([circle], shifted, 1000, 1000)
    const vertical = lines.filter((line) => line.x1 === line.x2).map((line) => line.x1)
    expect(vertical).toEqual([350, 450, 550, 650])
    const chord = lines.find((line) => line.x1 === 450 && line.x2 === 450)!
    expect(chord.y2 - chord.y1).toBeCloseTo(2 * Math.sqrt(200 ** 2 - 50 ** 2), -1)
    expect(total(lines)).toBeGreaterThan(0)
  })

  it('has nothing to draw without a square grid or a floor', () => {
    expect(floorGridLines([], grid, 500, 500)).toEqual([])
    expect(floorGridLines([square(0, 0, 300)], { ...grid, type: 'none' }, 500, 500)).toEqual([])
  })
})
