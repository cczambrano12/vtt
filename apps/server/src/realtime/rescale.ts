import {
  cellPitch,
  type GridSpec,
  type Light,
  type PatchOp,
  type Token,
  type Wall,
} from '@vtt/shared'
import { eq } from 'drizzle-orm'
import { db } from '../db/client'
import { toLight, toToken, toWall } from '../db/mappers'
import { lights, tokens, walls } from '../db/schema'

/**
 * Two calibration changes move content stored in map pixels:
 *
 * - A new **cell size** changes how many pixels one cell is. Token footprints
 *   are sized in cells and light radii in feet, so they scale with it: a 2×2
 *   token stays 2×2 and a 30 ft torch still reaches 30 ft.
 * - A new **world size** stretches the map image (that is how the GM resizes
 *   it to line its printed grid up). Walls, tokens and lights sit on features
 *   of that image, so their positions stretch with it.
 */
export type GridScale = {
  /** Token footprints: sized in cells of `gridSize`. */
  tokens: number
  /** Light radii: measured in feet, i.e. in cell pitch (hex pitch ≠ size). */
  lights: number
  /** Positions: the map image's horizontal and vertical stretch. */
  x: number
  y: number
}

export const NO_SCALE: GridScale = { tokens: 1, lights: 1, x: 1, y: 1 }

const ratioOf = (before: number, after: number) => {
  if (!(before > 0) || !(after > 0)) return 1
  const ratio = after / before
  return Math.abs(ratio - 1) < 1e-9 ? 1 : ratio
}

type Calibration = Pick<GridSpec, 'type' | 'size'> & { width: number; height: number }

export function gridScale(before: Calibration, after: Calibration): GridScale {
  return {
    tokens: ratioOf(before.size, after.size),
    lights: ratioOf(cellPitch(before), cellPitch(after)),
    x: ratioOf(before.width, after.width),
    y: ratioOf(before.height, after.height),
  }
}

export const isNoScale = (scale: GridScale) =>
  scale.tokens === 1 && scale.lights === 1 && scale.x === 1 && scale.y === 1
const moves = (scale: GridScale) => scale.x !== 1 || scale.y !== 1

const round = (value: number) => Math.round(value * 100) / 100

export function scaleToken(token: Token, scale: GridScale): Token {
  return {
    ...token,
    x: round(token.x * scale.x),
    y: round(token.y * scale.y),
    w: Math.max(1, round(token.w * scale.tokens)),
    h: Math.max(1, round(token.h * scale.tokens)),
    light: token.light
      ? { ...token.light, radius: Math.max(1, round(token.light.radius * scale.lights)) }
      : null,
  }
}

export function scaleLight(light: Light, scale: GridScale): Light {
  return {
    ...light,
    x: round(light.x * scale.x),
    y: round(light.y * scale.y),
    radius: Math.max(1, round(light.radius * scale.lights)),
  }
}

export function scaleWall(wall: Wall, scale: GridScale): Wall {
  return {
    ...wall,
    points: wall.points.map(
      ([x, y]) => [round(x * scale.x), round(y * scale.y)] as [number, number],
    ),
  }
}

/** Patch ops that rescale a live room's content. */
export function rescaleOps(
  room: { tokens: Map<string, Token>; lights: Map<string, Light>; walls: Map<string, Wall> },
  scale: GridScale,
): PatchOp[] {
  if (isNoScale(scale)) return []
  const ops: PatchOp[] = []
  for (const token of room.tokens.values()) {
    ops.push({ op: 'put', coll: 'tokens', id: token.id, data: scaleToken(token, scale) })
  }
  for (const light of room.lights.values()) {
    ops.push({ op: 'put', coll: 'lights', id: light.id, data: scaleLight(light, scale) })
  }
  if (moves(scale)) {
    for (const wall of room.walls.values()) {
      ops.push({ op: 'put', coll: 'walls', id: wall.id, data: scaleWall(wall, scale) })
    }
  }
  return ops
}

/** The same rescale for a scene with no table open: straight to SQLite. */
export function rescaleStoredScene(sceneId: string, scale: GridScale): void {
  if (isNoScale(scale)) return
  const now = Date.now()
  db.transaction((tx) => {
    for (const row of tx.select().from(tokens).where(eq(tokens.sceneId, sceneId)).all()) {
      const scaled = scaleToken(toToken(row), scale)
      tx.update(tokens)
        .set({
          x: scaled.x,
          y: scaled.y,
          w: scaled.w,
          h: scaled.h,
          light: scaled.light,
          updatedAt: now,
        })
        .where(eq(tokens.id, row.id))
        .run()
    }
    for (const row of tx.select().from(lights).where(eq(lights.sceneId, sceneId)).all()) {
      const scaled = scaleLight(toLight(row), scale)
      tx.update(lights)
        .set({ x: scaled.x, y: scaled.y, radius: scaled.radius })
        .where(eq(lights.id, row.id))
        .run()
    }
    if (moves(scale)) {
      for (const row of tx.select().from(walls).where(eq(walls.sceneId, sceneId)).all()) {
        tx.update(walls)
          .set({ points: scaleWall(toWall(row), scale).points })
          .where(eq(walls.id, row.id))
          .run()
      }
    }
  })
}
