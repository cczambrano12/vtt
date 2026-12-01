import {
  newId,
  WALL_DEFAULTS,
  type Drawing,
  type Light,
  type PatchOp,
  type Scene,
  type Token,
  type Wall,
} from '@vtt/shared'
import { eq } from 'drizzle-orm'
import { db } from '../db/client'
import { toLight, toToken, toWall } from '../db/mappers'
import { drawings, lights, tokens, walls } from '../db/schema'
import { contourLines } from '../mapping/contour'
import { diffWalls } from '../mapping/diff'
import { cropFloor, type Canvas, type Floor } from '../mapping/floor'
import { openingsOf } from '../mapping/openings'

/**
 * Drawn scenes: how a floor becomes patch ops, and what a drawn scene may not
 * do. The geometry itself is in `mapping/`.
 */

export const DRAW_HISTORY_LIMIT = 50

export const canvasOf = (scene: Scene): Canvas => ({
  width: scene.width,
  height: scene.height,
  cellSize: scene.gridSize,
})

export function loadDrawing(sceneId: string): Drawing {
  const row = db.select().from(drawings).where(eq(drawings.sceneId, sceneId)).get()
  return makeDrawing(sceneId, row?.rings ?? [], undefined, row?.updatedAt)
}

export function makeDrawing(
  sceneId: string,
  rings: Floor,
  history: { undo: unknown[]; redo: unknown[] } = { undo: [], redo: [] },
  updatedAt = Date.now(),
): Drawing {
  return {
    sceneId,
    rings,
    canUndo: history.undo.length > 0,
    canRedo: history.redo.length > 0,
    updatedAt,
  }
}

export const drawingOp = (drawing: Drawing): PatchOp => ({
  op: 'put',
  coll: 'drawing',
  id: drawing.sceneId,
  data: drawing,
})

/** The changes that make a scene's derived walls match `floor` and its openings. */
export function derivedWallOps(scene: Scene, floor: Floor, all: Iterable<Wall>): PatchOp[] {
  const manual: Wall[] = []
  const derived: Wall[] = []
  for (const wall of all) (wall.source === 'drawing' ? derived : manual).push(wall)

  const diff = diffWalls(derived, contourLines(floor, openingsOf(manual), scene.gridSize))
  const now = Date.now()
  const ops: PatchOp[] = diff.del.map((id) => ({ op: 'del', coll: 'walls', id }))
  for (const points of diff.put) {
    const wall: Wall = {
      id: newId('wal'),
      sceneId: scene.id,
      points,
      kind: 'wall',
      ...WALL_DEFAULTS.wall,
      secret: false,
      source: 'drawing',
      createdAt: now,
    }
    ops.push({ op: 'put', coll: 'walls', id: wall.id, data: wall })
  }
  return ops
}

/**
 * `ops` plus the derived walls that follow from them: a door, window or one-way
 * wall that appears, moves or goes away changes what the contour leaves open.
 */
export function withDerivedWalls(
  room: { scene: Scene; drawing: Drawing | null; walls: ReadonlyMap<string, Wall> },
  ops: PatchOp[],
): PatchOp[] {
  if (!room.drawing) return ops
  const next = new Map(room.walls)
  let openings = false
  const isOpening = (wall: Wall | undefined) => wall !== undefined && wall.kind !== 'wall'
  for (const op of ops) {
    if (op.coll !== 'walls') continue
    if (isOpening(room.walls.get(op.id))) openings = true
    if (op.op === 'del') next.delete(op.id)
    else {
      if (isOpening(op.data as Wall)) openings = true
      next.set(op.id, op.data as Wall)
    }
  }
  if (!openings) return ops
  return [...ops, ...derivedWallOps(room.scene, room.drawing.rings, next.values())]
}

/** Why a drawn scene may not change this way, or null when it may. */
export function drawnSceneProblem(before: Scene, after: Scene, floor: Floor): string | null {
  if (after.mapKind !== 'drawn') return null
  if (after.gridType !== 'square') return 'Drawn maps use a square grid.'
  if (after.mapAssetId !== null) return 'A drawn map cannot have a map image.'
  if (
    floor.length > 0 &&
    (before.gridSize !== after.gridSize ||
      before.offsetX !== after.offsetX ||
      before.offsetY !== after.offsetY)
  ) {
    return 'Clear the drawing before changing its grid.'
  }
  return null
}

type SceneContent = {
  floor: Floor
  walls: Iterable<Wall>
  tokens: Iterable<Token>
  lights: Iterable<Light>
}

/**
 * A drawn scene's canvas crops and extends instead of stretching: the floor is
 * cut to it, and whatever stood outside is brought back to its edge. `earlier`
 * are ops of the same patch (a rescale) that this must build on.
 */
export function resizeCanvasOps(
  scene: Scene,
  content: SceneContent,
  earlier: PatchOp[] = [],
): PatchOp[] {
  const rescaled = new Map(earlier.map((op) => [op.id, op.op === 'put' ? op.data : undefined]))
  const floor = cropFloor(content.floor, canvasOf(scene))
  const ops: PatchOp[] = [
    drawingOp(makeDrawing(scene.id, floor)),
    ...derivedWallOps(scene, floor, content.walls),
  ]
  const inside = <T extends { id: string; x: number; y: number }>(
    coll: 'tokens' | 'lights',
    stored: T,
  ) => {
    const item = (rescaled.get(stored.id) as T | undefined) ?? stored
    const x = Math.min(scene.width, Math.max(0, item.x))
    const y = Math.min(scene.height, Math.max(0, item.y))
    if (x !== item.x || y !== item.y) {
      ops.push({ op: 'put', coll, id: item.id, data: { ...item, x, y } })
    }
  }
  for (const token of content.tokens) inside('tokens', token)
  for (const light of content.lights) inside('lights', light)
  return ops
}

/** The same resize for a scene with no table open: straight to SQLite. */
export function resizeStoredCanvas(scene: Scene): void {
  const now = Date.now()
  db.transaction((tx) => {
    const ops = resizeCanvasOps(scene, {
      floor: loadDrawing(scene.id).rings,
      walls: tx.select().from(walls).where(eq(walls.sceneId, scene.id)).all().map(toWall),
      tokens: tx.select().from(tokens).where(eq(tokens.sceneId, scene.id)).all().map(toToken),
      lights: tx.select().from(lights).where(eq(lights.sceneId, scene.id)).all().map(toLight),
    })
    for (const op of ops) {
      if (op.coll === 'walls') {
        if (op.op === 'del') tx.delete(walls).where(eq(walls.id, op.id)).run()
        else
          tx.insert(walls)
            .values(op.data as Wall)
            .run()
      } else if (op.op === 'put' && op.coll === 'drawing') {
        const { rings } = op.data as Drawing
        tx.insert(drawings)
          .values({ sceneId: scene.id, rings, updatedAt: now })
          .onConflictDoUpdate({ target: drawings.sceneId, set: { rings, updatedAt: now } })
          .run()
      } else if (op.op === 'put' && op.coll === 'tokens') {
        const { x, y } = op.data as Token
        tx.update(tokens).set({ x, y, updatedAt: now }).where(eq(tokens.id, op.id)).run()
      } else if (op.op === 'put' && op.coll === 'lights') {
        const { x, y } = op.data as Light
        tx.update(lights).set({ x, y }).where(eq(lights.id, op.id)).run()
      }
    }
  })
}
