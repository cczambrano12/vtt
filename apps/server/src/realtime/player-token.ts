import {
  cellPitch,
  distance,
  newId,
  snapPoint,
  tokenSizeForCells,
  type GridSpec,
  type Point,
  type Scene,
  type Token,
} from '@vtt/shared'
import { eq } from 'drizzle-orm'
import { db } from '../db/client'
import { toToken } from '../db/mappers'
import { tokens as tokensTable } from '../db/schema'
import { onFloor, type Floor } from '../mapping/floor'
import { loadDrawing } from './drawing'
import { getRoom, publishToSession } from './registry'

/** How many cells out from the centre to look for an empty spot. */
const SEARCH_RINGS = 8

/**
 * A new player gets a token of their own: one cell, named after them, on the
 * free cell nearest the middle of the scene (on a drawn map, the nearest one
 * with floor). It is published live when the
 * table is open, otherwise stored for the next snapshot.
 */
export function spawnPlayerToken(
  sessionId: string,
  scene: Scene,
  member: { id: string; displayName: string },
): Token {
  const room = getRoom(sessionId)
  const existing =
    room && room.scene.id === scene.id
      ? [...room.tokens.values()]
      : db.select().from(tokensTable).where(eq(tokensTable.sceneId, scene.id)).all().map(toToken)

  const grid: GridSpec = {
    type: scene.gridType,
    size: scene.gridSize,
    offsetX: scene.offsetX,
    offsetY: scene.offsetY,
    orientation: scene.hexOrientation,
  }
  const size = tokenSizeForCells(1, scene.gridSize)
  const floor = scene.mapKind === 'drawn' ? loadDrawing(scene.id).rings : []
  const spot =
    (floor.length > 0 && freeFloor(scene, grid, existing, floor)) || freeSpot(scene, grid, existing)
  const now = Date.now()
  const token: Token = {
    id: newId('tok'),
    sceneId: scene.id,
    name: member.displayName.slice(0, 80),
    kind: 'pc',
    assetId: null,
    x: spot.x,
    y: spot.y,
    w: size.w,
    h: size.h,
    rotation: 0,
    z: existing.reduce((highest, token) => Math.max(highest, token.z), 0) + 1,
    locked: false,
    ownerMemberId: member.id,
    stats: {},
    conditions: [],
    light: null,
    createdAt: now,
    updatedAt: now,
  }

  const live =
    room?.scene.id === scene.id &&
    publishToSession(sessionId, [{ op: 'put', coll: 'tokens', id: token.id, data: token }])
  if (!live) db.insert(tokensTable).values(token).run()
  return token
}

/**
 * The cell nearest the scene centre that has floor and no token. Null when
 * there is none, e.g. a cave too small for any cell's centre.
 */
function freeFloor(scene: Scene, grid: GridSpec, tokens: Token[], floor: Floor): Point | null {
  const centre = { x: scene.width / 2, y: scene.height / 2 }
  const taken = (point: Point) => tokens.some((token) => distance(token, point) < grid.size * 0.5)
  const candidates: Point[] = []
  const cells = (span: number, offset: number) => {
    const first = Math.ceil((0 - offset) / grid.size - 0.5)
    const last = Math.floor((span - offset) / grid.size - 0.5)
    return Array.from(
      { length: Math.max(0, last - first + 1) },
      (_, i) => offset + (first + i + 0.5) * grid.size,
    )
  }
  for (const y of cells(scene.height, grid.offsetY)) {
    for (const x of cells(scene.width, grid.offsetX)) candidates.push({ x, y })
  }
  candidates.sort((a, b) => distance(a, centre) - distance(b, centre))
  return candidates.find((point) => onFloor(floor, point.x, point.y) && !taken(point)) ?? null
}

/** The cell nearest the scene centre that no token stands on. */
function freeSpot(scene: Scene, grid: GridSpec, tokens: Token[]): Point {
  const centre = { x: scene.width / 2, y: scene.height / 2 }
  const pitch = grid.type === 'none' ? Math.max(scene.gridSize, 8) : cellPitch(grid)
  const snap = (point: Point) => snapPoint(point, grid, 'cell')
  const inside = (point: Point) =>
    point.x >= 0 && point.y >= 0 && point.x <= scene.width && point.y <= scene.height
  const taken = (point: Point) => tokens.some((token) => distance(token, point) < pitch * 0.5)

  const candidates: Point[] = []
  for (let dy = -SEARCH_RINGS; dy <= SEARCH_RINGS; dy++) {
    for (let dx = -SEARCH_RINGS; dx <= SEARCH_RINGS; dx++) {
      candidates.push(snap({ x: centre.x + dx * pitch, y: centre.y + dy * pitch }))
    }
  }
  candidates.sort((a, b) => distance(a, centre) - distance(b, centre))
  return candidates.find((point) => inside(point) && !taken(point)) ?? snap(centre)
}
