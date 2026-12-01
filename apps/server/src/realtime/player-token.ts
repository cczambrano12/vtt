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
import { getRoom, publishToSession } from './registry'

/** How many cells out from the centre to look for an empty spot. */
const SEARCH_RINGS = 8

/**
 * A new player gets a token of their own: one cell, named after them, on the
 * free cell nearest the middle of the scene. It is published live when the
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
  const spot = freeSpot(scene, grid, existing)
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
