import { cellPitch, type GridSpec, type Light, type PatchOp, type Token } from '@vtt/shared'
import { eq } from 'drizzle-orm'
import { db } from '../db/client'
import { toLight, toToken } from '../db/mappers'
import { lights, tokens } from '../db/schema'

/**
 * Recalibrating the grid changes how many map pixels one cell is. Tokens and
 * light radii are stored in map pixels, so they scale with the cell: a 2×2
 * token stays 2×2 cells and a 30 ft torch still reaches 30 ft. Positions do
 * not move: they are points on the map image, which did not change.
 */
export type GridScale = {
  /** Token footprints: sized in cells of `gridSize`. */
  tokens: number
  /** Light radii: measured in feet, i.e. in cell pitch (hex pitch ≠ size). */
  lights: number
}

export const NO_SCALE: GridScale = { tokens: 1, lights: 1 }

const ratioOf = (before: number, after: number) => {
  if (!(before > 0) || !(after > 0)) return 1
  const ratio = after / before
  return Math.abs(ratio - 1) < 1e-9 ? 1 : ratio
}

export function gridScale(
  before: Pick<GridSpec, 'type' | 'size'>,
  after: Pick<GridSpec, 'type' | 'size'>,
): GridScale {
  return {
    tokens: ratioOf(before.size, after.size),
    lights: ratioOf(cellPitch(before), cellPitch(after)),
  }
}

export const isNoScale = (scale: GridScale) => scale.tokens === 1 && scale.lights === 1

const round = (value: number) => Math.round(value * 100) / 100

export function scaleToken(token: Token, scale: GridScale): Token {
  return {
    ...token,
    w: Math.max(1, round(token.w * scale.tokens)),
    h: Math.max(1, round(token.h * scale.tokens)),
    light: token.light
      ? { ...token.light, radius: Math.max(1, round(token.light.radius * scale.lights)) }
      : null,
  }
}

export function scaleLight(light: Light, ratio: number): Light {
  return { ...light, radius: Math.max(1, round(light.radius * ratio)) }
}

/** Patch ops that rescale a live room's tokens and lights. */
export function rescaleOps(
  roomTokens: Iterable<Token>,
  roomLights: Iterable<Light>,
  scale: GridScale,
): PatchOp[] {
  if (isNoScale(scale)) return []
  const ops: PatchOp[] = []
  for (const token of roomTokens) {
    ops.push({ op: 'put', coll: 'tokens', id: token.id, data: scaleToken(token, scale) })
  }
  if (scale.lights === 1) return ops
  for (const light of roomLights) {
    ops.push({ op: 'put', coll: 'lights', id: light.id, data: scaleLight(light, scale.lights) })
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
        .set({ w: scaled.w, h: scaled.h, light: scaled.light, updatedAt: now })
        .where(eq(tokens.id, row.id))
        .run()
    }
    for (const row of tx.select().from(lights).where(eq(lights.sceneId, sceneId)).all()) {
      const scaled = scaleLight(toLight(row), scale.lights)
      tx.update(lights).set({ radius: scaled.radius }).where(eq(lights.id, row.id)).run()
    }
  })
}
