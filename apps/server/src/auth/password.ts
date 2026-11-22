import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto'

/**
 * scrypt password hashing. Argon2id would be marginally better, but this avoids
 * a native dependency for a single local GM account and is OWASP-recommended.
 */

const N = 1 << 15
const R = 8
const P = 1
const KEY_LENGTH = 64
const MAX_MEM = 96 * 1024 * 1024
const SCHEME = 'scrypt'

export function hashPassword(password: string): string {
  const salt = randomBytes(16)
  const key = scryptSync(password, salt, KEY_LENGTH, { N, r: R, p: P, maxmem: MAX_MEM })
  return `${SCHEME}$${N}$${R}$${P}$${salt.toString('base64url')}$${key.toString('base64url')}`
}

export function verifyPassword(password: string, stored: string): boolean {
  const [scheme, n, r, p, salt, key] = stored.split('$')
  if (scheme !== SCHEME || !n || !r || !p || !salt || !key) return false

  const expected = Buffer.from(key, 'base64url')
  if (expected.length === 0) return false

  try {
    const actual = scryptSync(password, Buffer.from(salt, 'base64url'), expected.length, {
      N: Number(n),
      r: Number(r),
      p: Number(p),
      maxmem: MAX_MEM,
    })
    return actual.length === expected.length && timingSafeEqual(expected, actual)
  } catch {
    return false
  }
}
