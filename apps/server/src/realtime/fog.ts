import {
  hexCenter,
  hexCorners,
  type DrawMode,
  type DrawShape,
  type Fog,
  type HexCell,
  type PatchOp,
  type Scene,
} from '@vtt/shared'
import { eq } from 'drizzle-orm'
import { db } from '../db/client'
import { fogs } from '../db/schema'
import { intersectRings, type Pair, type Ring } from '../mapping/boolean'
import { applyRings, cropFloor, ringArea, type Floor } from '../mapping/floor'
import { shapeRings } from '../mapping/shapes'
import { canvasOf } from './drawing'

/**
 * The darkness the GM erased by hand. It is an area like a drawn floor, so the
 * geometry is shared with `mapping/`. Single hexes revealed from the context
 * menu are kept as cells on the scene; both belong to one history.
 */

export type FogState = { rings: Floor; hexes: HexCell[] }
export type FogHistory = { undo: FogState[]; redo: FogState[] }

export const FOG_HISTORY_LIMIT = 50
/** A revealed hex is only touched by a stroke that covers more of it than this. */
const MIN_HEX_SHARE = 0.01
/** Hexes turned into an area overlap a little, so neighbours leave no seam. */
const HEX_SEAM = 0.5

export const emptyFogHistory = (): FogHistory => ({ undo: [], redo: [] })

export function loadFog(sceneId: string): Fog {
  const row = db.select().from(fogs).where(eq(fogs.sceneId, sceneId)).get()
  return makeFog(sceneId, row?.rings ?? [], undefined, row?.updatedAt)
}

export function makeFog(
  sceneId: string,
  rings: Floor,
  history: FogHistory = emptyFogHistory(),
  updatedAt = Date.now(),
): Fog {
  return {
    sceneId,
    rings,
    canUndo: history.undo.length > 0,
    canRedo: history.redo.length > 0,
    updatedAt,
  }
}

export const fogOp = (fog: Fog): PatchOp => ({
  op: 'put',
  coll: 'fog',
  id: fog.sceneId,
  data: fog,
})

/** The state after one stroke, or null when the stroke changes nothing. */
export function applyFogStroke(
  state: FogState,
  mode: DrawMode,
  shape: DrawShape,
  scene: Scene,
): FogState | null {
  const stroke = shapeRings(shape)
  const canvas = canvasOf(scene)
  const touched = mode === 'fill' ? hexesUnder(state.hexes, stroke, scene) : []
  if (touched.length === 0) {
    const rings = applyRings(state.rings, mode, stroke, canvas)
    return rings && { ...state, rings }
  }
  // Half-covered hexes cannot stay cells: they become part of the area, and
  // the stroke is then cut out of that.
  const cells = touched.map((cell) => hexRing(cell, scene, HEX_SEAM))
  const opened = applyRings(state.rings, 'carve', cells, canvas) ?? state.rings
  const gone = new Set(touched)
  return {
    rings: applyRings(opened, 'fill', stroke, canvas) ?? opened,
    hexes: state.hexes.filter((cell) => !gone.has(cell)),
  }
}

/** Reveals or hides one hex cell; null when that changes nothing. */
export function applyFogHex(
  state: FogState,
  col: number,
  row: number,
  revealed: boolean,
  scene: Scene,
): FogState | null {
  const hexes = state.hexes.filter(([c, r]) => c !== col || r !== row)
  const had = hexes.length !== state.hexes.length
  if (revealed) return had ? null : { ...state, hexes: [...hexes, [col, row]] }
  // The eraser may have opened this cell too.
  const rings = applyRings(state.rings, 'fill', [hexRing([col, row], scene)], canvasOf(scene))
  if (!had && !rings) return null
  return { rings: rings ?? state.rings, hexes: had ? hexes : state.hexes }
}

/** A map image stretches with its world size and so does what was erased on it. */
export function refitFog(rings: Floor, scene: Scene, stretch: { x: number; y: number }): Floor {
  const scaled = rings.map((ring) => ring.map(([x, y]): Pair => [x * stretch.x, y * stretch.y]))
  return cropFloor(scaled, canvasOf(scene))
}

/**
 * What a moved grid or a new world size does to a live table's fog: the area
 * is refitted and earlier states, which hold cells of the old grid, are void.
 */
export function recalibrateFogOps(
  room: { scene: Scene; fog: Fog },
  scene: Scene,
  stretch: { x: number; y: number },
): PatchOp[] {
  const { rings, canUndo, canRedo } = room.fog
  const resized = room.scene.width !== scene.width || room.scene.height !== scene.height
  const moved = resized && rings.length > 0
  if (!moved && !canUndo && !canRedo) return []
  return [fogOp(makeFog(scene.id, moved ? refitFog(rings, scene, stretch) : rings))]
}

/** The same for a scene with no table open: straight to SQLite. */
export function refitStoredFog(scene: Scene, stretch: { x: number; y: number }): void {
  const fog = loadFog(scene.id)
  if (fog.rings.length === 0) return
  db.update(fogs)
    .set({ rings: refitFog(fog.rings, scene, stretch), updatedAt: Date.now() })
    .where(eq(fogs.sceneId, scene.id))
    .run()
}

function hexRing([col, row]: HexCell, scene: Scene, grow = 0): Ring {
  const grid = {
    type: scene.gridType,
    size: scene.gridSize,
    offsetX: scene.offsetX,
    offsetY: scene.offsetY,
    orientation: scene.hexOrientation,
  }
  const center = hexCenter(col, row, grid)
  return hexCorners(center, scene.gridSize + grow, scene.hexOrientation).map(({ x, y }): Pair => [
    x,
    y,
  ])
}

function hexesUnder(hexes: HexCell[], stroke: Ring[], scene: Scene): HexCell[] {
  if (scene.gridType !== 'hex' || hexes.length === 0) return []
  const area = bounds(stroke)
  return hexes.filter((cell) => {
    const ring = hexRing(cell, scene)
    const box = bounds([ring])
    if (
      box.minX > area.maxX ||
      box.maxX < area.minX ||
      box.minY > area.maxY ||
      box.maxY < area.minY
    ) {
      return false
    }
    const covered = intersectRings([ring], stroke).reduce((sum, part) => sum + ringArea(part), 0)
    return covered > Math.abs(ringArea(ring)) * MIN_HEX_SHARE
  })
}

function bounds(rings: Ring[]) {
  const box = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity }
  for (const ring of rings) {
    for (const [x, y] of ring) {
      box.minX = Math.min(box.minX, x)
      box.minY = Math.min(box.minY, y)
      box.maxX = Math.max(box.maxX, x)
      box.maxY = Math.max(box.maxY, y)
    }
  }
  return box
}
