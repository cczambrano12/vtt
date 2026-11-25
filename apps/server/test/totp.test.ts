import { describe, expect, it } from 'vitest'
import {
  base32Decode,
  base32Encode,
  hotp,
  newRecoveryCodes,
  otpauthUrl,
  totp,
  verifyTotp,
} from '../src/lib/totp'

const RFC_SECRET = Buffer.from('12345678901234567890')

describe('HOTP (RFC 4226 appendix D)', () => {
  it('matches the published values for counters 0–9', () => {
    expect(Array.from({ length: 10 }, (_, counter) => hotp(RFC_SECRET, counter))).toEqual([
      '755224',
      '287082',
      '359152',
      '969429',
      '338314',
      '254676',
      '287922',
      '162583',
      '399871',
      '520489',
    ])
  })
})

describe('TOTP (RFC 6238 appendix B, SHA-1)', () => {
  it('matches the published 8-digit values', () => {
    const vectors: [number, string][] = [
      [59, '94287082'],
      [1111111109, '07081804'],
      [1111111111, '14050471'],
      [1234567890, '89005924'],
      [2000000000, '69279037'],
      [20000000000, '65353130'],
    ]
    for (const [time, code] of vectors) expect(totp(RFC_SECRET, time, 8), String(time)).toBe(code)
  })

  it('accepts one step of drift either way and refuses replays', () => {
    const now = 1_800_000_000
    const code = totp(RFC_SECRET, now)
    const step = verifyTotp(RFC_SECRET, code, now)
    expect(step).not.toBeNull()
    expect(verifyTotp(RFC_SECRET, code, now + 30)).toBe(step)
    expect(verifyTotp(RFC_SECRET, code, now - 30)).toBe(step)
    expect(verifyTotp(RFC_SECRET, code, now + 90)).toBeNull()
    expect(verifyTotp(RFC_SECRET, code, now, step)).toBeNull()
    expect(verifyTotp(RFC_SECRET, '12345', now)).toBeNull()
    expect(verifyTotp(RFC_SECRET, 'abcdef', now)).toBeNull()
  })
})

describe('encoding helpers', () => {
  it('round-trips base32 (RFC 4648 test vector)', () => {
    expect(base32Encode(Buffer.from('foobar'))).toBe('MZXW6YTBOI')
    expect(base32Decode('mzxw 6ytb oi').toString()).toBe('foobar')
  })

  it('builds an otpauth URI authenticator apps accept', () => {
    const url = otpauthUrl(RFC_SECRET, 'Keeper')
    expect(url).toMatch(/^otpauth:\/\/totp\/VTT%3AKeeper\?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ&/)
    expect(url).toContain('issuer=VTT')
    expect(url).toContain('period=30')
  })

  it('makes distinct, readable recovery codes', () => {
    const codes = newRecoveryCodes()
    expect(codes).toHaveLength(10)
    expect(new Set(codes).size).toBe(10)
    for (const code of codes) expect(code).toMatch(/^[a-z2-7]{4}-[a-z2-7]{4}-[a-z2-7]{2}$/)
  })
})
