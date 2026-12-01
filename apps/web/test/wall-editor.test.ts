import { distanceToSegment, type Wall, type WallCreate } from '@vtt/shared'
import { beforeEach, describe, expect, it } from 'vitest'
import { WallEditor } from '../src/table/walls/editor'

type Batch = { put: WallCreate[]; del: string[] }

const SCALE = 1
const square = { type: 'square' as const, size: 100, offsetX: 0, offsetY: 0 }

/** Simulates the server: applies a batch and echoes the result back. */
function harness() {
  const server = new Map<string, Wall>()
  const batches: Batch[] = []
  let changes = 0
  const editor = new WallEditor({
    sceneId: () => 'scn_test',
    commit: (batch) => {
      batches.push(batch)
      for (const id of batch.del) server.delete(id)
      for (const input of batch.put) {
        const existing = server.get(input.id!)
        server.set(input.id!, {
          ...input,
          id: input.id!,
          sceneId: 'scn_test',
          source: 'manual',
          createdAt: existing?.createdAt ?? 1,
        })
      }
    },
    onChange: () => {
      changes += 1
    },
  })
  editor.setGrid(square)
  const echo = () => editor.setWalls(server.values())
  return { editor, server, batches, echo, changes: () => changes }
}

describe('WallEditor drafting', () => {
  let h: ReturnType<typeof harness>
  beforeEach(() => {
    h = harness()
  })

  it('chains snapped points and commits one stroke on finish', () => {
    h.editor.tap({ x: 103, y: 96 }, SCALE)
    h.editor.tap({ x: 298, y: 104 }, SCALE)
    h.editor.tap({ x: 304, y: 251 }, SCALE)
    expect(h.editor.state().draftPoints).toBe(3)
    expect(h.editor.finish()).toBe(true)

    expect(h.batches).toHaveLength(1)
    const wall = h.batches[0]!.put[0]!
    expect(wall.points).toEqual([
      [100, 100],
      [300, 100],
      [300, 250],
    ])
    expect(wall.id).toMatch(/^wal_[0-9a-f]{20}$/)
    expect(wall.kind).toBe('wall')
    expect(h.editor.draft).toBeNull()
  })

  it('closes a room when the first point is tapped again', () => {
    for (const point of [
      { x: 0, y: 0 },
      { x: 200, y: 0 },
      { x: 200, y: 200 },
      { x: 3, y: 2 },
    ]) {
      h.editor.tap(point, SCALE)
    }
    const wall = h.batches[0]!.put[0]!
    expect(wall.points).toHaveLength(4)
    expect(wall.points[3]).toEqual([0, 0])
  })

  it('does not commit a single point, and Alt places points freely', () => {
    h.editor.tap({ x: 13, y: 17 }, SCALE, true)
    expect(h.editor.draft?.[0]).toEqual({ x: 13, y: 17 })
    expect(h.editor.finish()).toBe(false)
    expect(h.batches).toHaveLength(0)
  })

  it('snaps to an existing vertex before the grid', () => {
    h.editor.tap({ x: 0, y: 0 }, SCALE, true)
    h.editor.tap({ x: 133, y: 77 }, SCALE, true)
    h.editor.finish()
    h.echo()
    // Within 12 screen px of (133, 77): joins the stroke exactly.
    expect(h.editor.snap({ x: 140, y: 80 }, SCALE)).toEqual({ x: 133, y: 77 })
    // Zoomed out, 12 screen px is 24 world px, so a farther point still joins.
    expect(h.editor.snap({ x: 150, y: 80 }, 0.5)).toEqual({ x: 133, y: 77 })
    // Far away: the half-cell grid.
    expect(h.editor.snap({ x: 260, y: 40 }, SCALE)).toEqual({ x: 250, y: 50 })
  })

  it('uses the chosen kind and its default flags', () => {
    h.editor.setStyle({ kind: 'window' })
    h.editor.tap({ x: 0, y: 0 }, SCALE)
    h.editor.tap({ x: 100, y: 0 }, SCALE)
    h.editor.finish()
    expect(h.batches[0]!.put[0]).toMatchObject({
      kind: 'window',
      blocksLight: false,
      blocksMove: true,
    })
  })

  it('removes the last point and cancels in stages', () => {
    h.editor.tap({ x: 0, y: 0 }, SCALE)
    h.editor.tap({ x: 100, y: 0 }, SCALE)
    h.editor.removeLastPoint()
    expect(h.editor.state().draftPoints).toBe(1)
    expect(h.editor.cancel()).toBe(true)
    expect(h.editor.draft).toBeNull()
    expect(h.editor.cancel()).toBe(false)
  })
})

describe('WallEditor on a drawn map', () => {
  let h: ReturnType<typeof harness>
  // A room whose top wall lies on the grid, and a round cave below it.
  const room: [number, number][] = [
    [100, 100],
    [500, 100],
    [500, 400],
    [100, 400],
  ]
  const cave = Array.from({ length: 40 }, (_, i): [number, number] => {
    const angle = (i / 40) * Math.PI * 2
    return [300 + 150 * Math.cos(angle), 800 + 150 * Math.sin(angle)]
  })
  const derived = (id: string, points: [number, number][]): Wall => ({
    id,
    sceneId: 'scn_test',
    points,
    kind: 'wall',
    open: false,
    blocksLight: true,
    blocksMove: true,
    secret: false,
    source: 'drawing',
    createdAt: 1,
  })
  const offRing = (point: { x: number; y: number }, ring: [number, number][]) =>
    Math.min(
      ...ring.map((a, i) => {
        const b = ring[(i + 1) % ring.length]!
        return distanceToSegment(point, { x: a[0], y: a[1] }, { x: b[0], y: b[1] })
      }),
    )

  beforeEach(() => {
    h = harness()
    h.server.set('wal_room', derived('wal_room', [...room, room[0]!]))
    h.editor.setOutline([room, cave])
    h.echo()
  })

  it('cannot select, grab or delete the walls of the drawing', () => {
    expect(h.editor.hitTest({ x: 300, y: 101 }, SCALE)).toBeNull()
    expect(h.editor.hitTest({ x: 100, y: 100 }, SCALE)).toBeNull()
    h.editor.tap({ x: 300, y: 100 }, SCALE)
    expect(h.editor.selectedId).toBeNull()
    // The tap starts a stroke on the wall instead: that is how a door is placed.
    expect(h.editor.draft).toEqual([{ x: 300, y: 100 }])
    h.editor.cancel()
    expect(h.editor.deleteSelected()).toBe(false)
    expect(h.batches).toEqual([])
  })

  it('still selects the GM’s own walls on top of them', () => {
    h.server.set('wal_door', {
      ...derived('wal_door', [
        [200, 100],
        [300, 100],
      ]),
      kind: 'door',
      source: 'manual',
    })
    h.echo()
    h.editor.tap({ x: 250, y: 101 }, SCALE)
    expect(h.editor.selectedId).toBe('wal_door')
  })

  it('snaps doors in straight walls to the wall and the grid', () => {
    expect(h.editor.snap({ x: 208, y: 109 }, SCALE)).toEqual({ x: 200, y: 100 })
    expect(h.editor.snap({ x: 338, y: 93 }, SCALE)).toEqual({ x: 350, y: 100 })
  })

  it('snaps to curved walls, where the grid has no points', () => {
    for (const angle of [0.3, 0.8, 1.9, 3.3, 5]) {
      const world = { x: 300 + 141 * Math.cos(angle), y: 800 + 141 * Math.sin(angle) }
      const snapped = h.editor.snap(world, SCALE)
      expect(offRing(snapped, cave)).toBeLessThan(0.02)
      expect(Math.hypot(snapped.x - world.x, snapped.y - world.y)).toBeLessThan(16)
    }
  })

  it('does not slide along a curve to where it happens to cross the grid', () => {
    // (150, 800) is on both the cave and the half-cell grid, 25 px further on.
    const snapped = h.editor.snap({ x: 160.8, y: 777.8 }, SCALE)
    expect(snapped.y).toBeLessThan(785)
  })

  it('snaps to walls that are off the grid', () => {
    h.editor.setOutline([
      [
        [111, 613],
        [577, 613],
        [577, 900],
        [111, 900],
      ],
    ])
    expect(h.editor.snap({ x: 333, y: 620 }, SCALE)).toEqual({ x: 333, y: 613 })
    // The left wall is the one that closes the ring.
    expect(h.editor.snap({ x: 118, y: 700 }, SCALE)).toEqual({ x: 111, y: 700 })
  })

  it('leaves the grid alone away from walls, and everything alone with Alt', () => {
    expect(h.editor.snap({ x: 308, y: 260 }, SCALE)).toEqual({ x: 300, y: 250 })
    expect(h.editor.snap({ x: 208, y: 109 }, SCALE, true)).toEqual({ x: 208, y: 109 })
    h.editor.setOutline([])
    expect(h.editor.snap({ x: 435, y: 810 }, SCALE)).toEqual({ x: 450, y: 800 })
  })

  it('slides a door along the wall it has already cut open', () => {
    // The server removed the stretch under the door from the derived wall.
    h.server.set(
      'wal_room',
      derived('wal_room', [
        [300, 100],
        [500, 100],
        [500, 400],
        [100, 400],
        [100, 100],
        [200, 100],
      ]),
    )
    h.server.set('wal_door', {
      ...derived('wal_door', [
        [200, 100],
        [300, 100],
      ]),
      kind: 'door',
      source: 'manual',
    })
    h.echo()
    h.editor.tap({ x: 250, y: 100 }, SCALE)
    h.editor.beginVertexDrag('wal_door', 1)
    h.editor.dragVertexTo({ x: 256, y: 110 }, SCALE)
    h.editor.endVertexDrag()
    expect(h.batches.at(-1)!.put[0]!.points).toEqual([
      [200, 100],
      [250, 100],
    ])
  })

  it('never sends a wall of the drawing to the server', () => {
    h.editor.setStyle({ kind: 'door' })
    h.editor.tap({ x: 200, y: 100 }, SCALE)
    h.editor.tap({ x: 300, y: 100 }, SCALE)
    h.editor.finish()
    h.echo()
    h.editor.undo()
    h.editor.redo()
    const touched = h.batches.flatMap((batch) => [...batch.del, ...batch.put.map((w) => w.id)])
    expect(touched).toHaveLength(3)
    expect(touched).not.toContain('wal_room')
  })
})

describe('WallEditor editing', () => {
  let h: ReturnType<typeof harness>
  let id = ''

  beforeEach(() => {
    h = harness()
    h.editor.tap({ x: 0, y: 0 }, SCALE)
    h.editor.tap({ x: 200, y: 0 }, SCALE)
    h.editor.tap({ x: 200, y: 200 }, SCALE)
    h.editor.finish()
    h.echo()
    id = [...h.server.keys()][0]!
  })

  it('selects a stroke by tapping it, and clears with a tap on empty space', () => {
    h.editor.tap({ x: 100, y: 4 }, SCALE)
    expect(h.editor.selectedId).toBe(id)
    h.editor.tap({ x: 900, y: 900 }, SCALE)
    expect(h.editor.selectedId).toBeNull()
    // The next empty tap starts drafting again.
    h.editor.tap({ x: 900, y: 900 }, SCALE)
    expect(h.editor.draft).not.toBeNull()
  })

  it('drags a vertex with snapping and records it as one undoable edit', () => {
    h.editor.tap({ x: 100, y: 0 }, SCALE)
    const hit = h.editor.hitTest({ x: 202, y: 198 }, SCALE)
    expect(hit).toMatchObject({ type: 'vertex', index: 2 })

    h.editor.beginVertexDrag(id, 2)
    h.editor.dragVertexTo({ x: 240, y: 260 }, SCALE)
    // A patch for another wall must not yank the vertex back mid-drag.
    h.echo()
    expect(h.editor.walls.get(id)!.points[2]).toEqual([250, 250])
    h.editor.endVertexDrag()

    expect(h.batches.at(-1)!.put[0]!.points[2]).toEqual([250, 250])
    h.echo()
    expect(h.editor.undo()).toBe(true)
    expect(h.batches.at(-1)!.put[0]!.points[2]).toEqual([200, 200])
    expect(h.editor.redo()).toBe(true)
    expect(h.batches.at(-1)!.put[0]!.points[2]).toEqual([250, 250])
  })

  it('inserts a point from the midpoint handle', () => {
    h.editor.tap({ x: 50, y: 2 }, SCALE)
    const hit = h.editor.hitTest({ x: 100, y: 0 }, SCALE)
    expect(hit).toMatchObject({ type: 'insert', index: 0 })
    h.editor.tap({ x: 100, y: 0 }, SCALE)
    expect(h.batches.at(-1)!.put[0]!.points).toEqual([
      [0, 0],
      [100, 0],
      [200, 0],
      [200, 200],
    ])
  })

  it('splits a stroke and undoes the split as one step', () => {
    expect(h.editor.splitAt(id, 1)).toBe(true)
    const split = h.batches.at(-1)!
    expect(split.del).toEqual([id])
    expect(split.put).toHaveLength(2)
    expect(split.put[0]!.points).toEqual([
      [0, 0],
      [200, 0],
    ])
    expect(split.put[1]!.points).toEqual([
      [200, 0],
      [200, 200],
    ])
    h.echo()

    h.editor.undo()
    const undo = h.batches.at(-1)!
    expect(undo.put.map((wall) => wall.id)).toEqual([id])
    expect(undo.del).toHaveLength(2)
    h.echo()
    expect([...h.server.keys()]).toEqual([id])
  })

  it('deletes and restores a stroke with the same id', () => {
    h.editor.deleteWall(id)
    h.echo()
    expect(h.server.size).toBe(0)
    h.editor.undo()
    h.echo()
    expect(h.server.get(id)?.points).toHaveLength(3)
  })

  it('deletes an end segment, keeping the rest of the stroke, and undoes it', () => {
    // [0,0] → [200,0] → [200,200]: removing segment 0 leaves only the tail.
    expect(h.editor.deleteSegment(id, 0)).toBe(true)
    expect(h.batches.at(-1)!.put).toHaveLength(1)
    expect(h.batches.at(-1)!.put[0]).toMatchObject({
      id,
      points: [
        [200, 0],
        [200, 200],
      ],
    })
    h.echo()
    h.editor.undo()
    h.echo()
    expect(h.server.get(id)?.points).toHaveLength(3)
  })

  it('deletes a middle segment, leaving two strokes, and undoes it as one step', () => {
    h.editor.tap({ x: 0, y: 400 }, SCALE)
    h.editor.tap({ x: 100, y: 400 }, SCALE)
    h.editor.tap({ x: 200, y: 400 }, SCALE)
    h.editor.tap({ x: 300, y: 400 }, SCALE)
    h.editor.finish()
    const line = h.batches.at(-1)!.put[0]!.id!
    h.echo()

    expect(h.editor.deleteSegment(line, 1)).toBe(true)
    const batch = h.batches.at(-1)!
    expect(batch.put.map((wall) => wall.points)).toEqual([
      [
        [0, 400],
        [100, 400],
      ],
      [
        [200, 400],
        [300, 400],
      ],
    ])
    expect(batch.put[0]!.id).toBe(line)
    h.echo()
    expect(h.server.size).toBe(3)

    h.editor.undo()
    h.echo()
    expect(h.server.size).toBe(2)
    expect(h.server.get(line)?.points).toHaveLength(4)
  })

  it('reopens a closed room when one of its segments is deleted', () => {
    h.editor.tap({ x: 0, y: 400 }, SCALE)
    h.editor.tap({ x: 100, y: 400 }, SCALE)
    h.editor.tap({ x: 100, y: 500 }, SCALE)
    h.editor.tap({ x: 0, y: 500 }, SCALE)
    h.editor.tap({ x: 0, y: 400 }, SCALE)
    const room = h.batches.at(-1)!.put[0]!.id!
    h.echo()

    expect(h.editor.deleteSegment(room, 1)).toBe(true)
    h.echo()
    expect(h.server.size).toBe(2)
    expect(h.server.get(room)?.points).toEqual([
      [100, 500],
      [0, 500],
      [0, 400],
      [100, 400],
    ])
  })

  it('keeps at least two points when removing vertices', () => {
    expect(h.editor.removeVertex(id, 1)).toBe(true)
    h.echo()
    expect(h.editor.removeVertex(id, 0)).toBe(false)
  })

  it('restyles the selected stroke and clears open on non-doors', () => {
    h.editor.selectedId = id
    h.editor.setStyle({ kind: 'door' })
    expect(h.batches.at(-1)!.put[0]).toMatchObject({ id, kind: 'door' })
    h.echo()
    h.editor.setStyle({ blocksLight: false })
    expect(h.batches.at(-1)!.put[0]).toMatchObject({ id, kind: 'door', blocksLight: false })
  })

  it('marks a door secret and drops the flag when it stops being a door', () => {
    h.editor.selectedId = id
    h.editor.setStyle({ kind: 'door' })
    h.echo()
    h.editor.setStyle({ secret: true })
    expect(h.batches.at(-1)!.put[0]).toMatchObject({ id, kind: 'door', secret: true })
    h.echo()
    h.editor.setStyle({ kind: 'wall' })
    expect(h.batches.at(-1)!.put[0]).toMatchObject({ id, kind: 'wall', secret: false })
    expect(h.editor.state().style.secret).toBe(false)
  })

  it('clears redo after a new edit and resets on a new scene', () => {
    h.editor.deleteWall(id)
    h.editor.undo()
    expect(h.editor.state().canRedo).toBe(true)
    h.editor.tap({ x: 500, y: 500 }, SCALE)
    h.editor.tap({ x: 600, y: 500 }, SCALE)
    h.editor.finish()
    expect(h.editor.state().canRedo).toBe(false)
    h.editor.resetHistory()
    expect(h.editor.state()).toMatchObject({ canUndo: false, canRedo: false, draftPoints: 0 })
  })
})

describe('WallEditor branching from an existing node', () => {
  it('a plain tap on a node selects; Shift starts a new stroke exactly on it', () => {
    const h = harness()
    h.editor.tap({ x: 100, y: 100 }, SCALE)
    h.editor.tap({ x: 300, y: 100 }, SCALE)
    h.editor.finish()
    h.echo()
    const first = h.batches[0]!.put[0]!

    // Plain tap on the end node: selection, no drafting.
    h.editor.tap({ x: 302, y: 101 }, SCALE)
    expect(h.editor.selectedId).toBe(first.id)
    expect(h.editor.draft).toBeNull()

    // Shift: a draft that starts on the node itself (snapped, not the cursor).
    h.editor.tap({ x: 303, y: 98 }, SCALE, false, true)
    expect(h.editor.selectedId).toBeNull()
    expect(h.editor.draft).toEqual([{ x: 300, y: 100 }])
    h.editor.tap({ x: 300, y: 300 }, SCALE)
    expect(h.editor.finish()).toBe(true)
    expect(h.batches[1]!.put[0]!.points).toEqual([
      [300, 100],
      [300, 300],
    ])
    // The original stroke is untouched.
    expect(h.batches[1]!.del).toEqual([])
  })

  it('starts a stroke from a node picked in the menu (tablets)', () => {
    const h = harness()
    h.editor.startDraft({ x: 400, y: 200 })
    expect(h.editor.draft).toEqual([{ x: 400, y: 200 }])
    h.editor.tap({ x: 600, y: 200 }, SCALE)
    expect(h.editor.finish()).toBe(true)
    expect(h.batches[0]!.put[0]!.points).toEqual([
      [400, 200],
      [600, 200],
    ])
  })
})
