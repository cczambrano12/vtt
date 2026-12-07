import { LIGHT_DEFAULT_DURATION_MS, type PatchOp, type Token, type TokenLight } from '@vtt/shared'

/**
 * Token lights burn out. The server owns the clock: a light gets its
 * `expiresAt` here when it is lit, keeps it through edits to its colour or
 * reach, and is removed from the token once that time passes. Clients only
 * read it (to dim the light over its last minutes, and for the GM's countdown).
 */

/** How often open rooms are swept for burnt-out lights. Clients fade on their own clock. */
export const LIGHT_SWEEP_MS = 5_000

/**
 * The light a token should store after a change, with the timer fields set by
 * the server. Whatever timer the client sent is ignored: only `token:lightTimer`
 * (GM) sets one directly.
 */
export function timedLight(
  before: TokenLight | null,
  after: TokenLight | null,
  now: number,
): TokenLight | null {
  if (!after) return null
  // A light the GM made endless stays endless; any other gets its burn time.
  const durationMs =
    before?.durationMs === undefined ? LIGHT_DEFAULT_DURATION_MS : before.durationMs
  if (!after.enabled || durationMs === null) return { ...after, durationMs, expiresAt: null }
  // Still burning: a new colour or reach does not refill it.
  if (before?.enabled && before.expiresAt != null) {
    return { ...after, durationMs, expiresAt: before.expiresAt }
  }
  return { ...after, durationMs, expiresAt: now + durationMs }
}

/** The light relit for `durationMs` from now, or endless when it is null. */
export function relitLight(light: TokenLight, durationMs: number | null, now: number): TokenLight {
  return {
    ...light,
    enabled: true,
    durationMs,
    expiresAt: durationMs === null ? null : now + durationMs,
  }
}

/**
 * Token changes due at `now`: burnt-out lights are removed, and lit lights from
 * before timers existed start their default hour. Endless lights are left alone.
 */
export function lightTimerOps(tokens: Iterable<Token>, now: number): PatchOp[] {
  const ops: PatchOp[] = []
  for (const token of tokens) {
    const light = token.light
    if (!light?.enabled) continue
    let next: Token | null = null
    if (light.expiresAt == null) {
      // Endless by the GM's choice.
      if (light.durationMs === null) continue
      next = { ...token, light: timedLight(null, light, now), updatedAt: now }
    } else if (light.expiresAt <= now) {
      next = { ...token, light: null, updatedAt: now }
    }
    if (next) ops.push({ op: 'put', coll: 'tokens', id: token.id, data: next })
  }
  return ops
}
