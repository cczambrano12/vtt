import { createHmac, timingSafeEqual } from 'node:crypto'
import { env } from '../env'

/**
 * Stateless bearer token for session members. Phase 2 verifies this on the
 * socket handshake; Phase 1 issues it at join time.
 */

export type MemberTokenPayload = {
  memberId: string
  sessionId: string
  /** Epoch ms. */
  exp: number
}

const TTL_MS = 12 * 60 * 60 * 1000
const b64 = (value: string) => Buffer.from(value, 'utf8').toString('base64url')
const sign = (body: string) =>
  createHmac('sha256', env.sessionSecret).update(body).digest('base64url')

export function signMemberToken(memberId: string, sessionId: string): string {
  const payload: MemberTokenPayload = { memberId, sessionId, exp: Date.now() + TTL_MS }
  const body = b64(JSON.stringify(payload))
  return `${body}.${sign(body)}`
}

export function verifyMemberToken(token: string): MemberTokenPayload | null {
  const [body, signature] = token.split('.')
  if (!body || !signature) return null

  const expected = Buffer.from(sign(body))
  const actual = Buffer.from(signature)
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return null

  try {
    const payload = JSON.parse(
      Buffer.from(body, 'base64url').toString('utf8'),
    ) as MemberTokenPayload
    if (typeof payload.exp !== 'number' || payload.exp < Date.now()) return null
    if (!payload.memberId || !payload.sessionId) return null
    return payload
  } catch {
    return null
  }
}

export function memberTokenFromHeader(value: string | string[] | undefined): string | null {
  const token = Array.isArray(value) ? value[0] : value
  return typeof token === 'string' && token.length > 0 ? token : null
}
