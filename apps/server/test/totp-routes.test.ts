import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { base32Decode, totp } from '../src/lib/totp'
import { createTestApp, sessionCookie, type TestContext } from './helpers'

const PASSWORD = 'two factor test password'

describe('GM two-factor sign-in', () => {
  let ctx: TestContext
  let app: FastifyInstance
  let cookie = ''
  let secret: Buffer
  let recovery: string[] = []

  const login = (body: Record<string, string>) =>
    app.inject({ method: 'POST', url: '/api/auth/login', payload: { password: PASSWORD, ...body } })
  const now = () => Math.floor(Date.now() / 1000)

  beforeAll(async () => {
    ctx = await createTestApp()
    app = ctx.app
    const setup = await app.inject({
      method: 'POST',
      url: '/api/auth/setup',
      payload: { name: 'Keeper', password: PASSWORD },
    })
    cookie = sessionCookie(setup)
  })

  afterAll(async () => {
    await ctx.cleanup()
  })

  it('starts off, and setup needs the password', async () => {
    const status = await app.inject({ method: 'GET', url: '/api/auth/totp', headers: { cookie } })
    expect(status.json()).toEqual({ enabled: false, recoveryCodesLeft: 0 })
    const wrong = await app.inject({
      method: 'POST',
      url: '/api/auth/totp/setup',
      headers: { cookie },
      payload: { password: 'nope' },
    })
    expect(wrong.statusCode).toBe(401)
  })

  it('enrols: a wrong first code is refused, the right one enables it and returns recovery codes', async () => {
    const setup = await app.inject({
      method: 'POST',
      url: '/api/auth/totp/setup',
      headers: { cookie },
      payload: { password: PASSWORD },
    })
    expect(setup.statusCode).toBe(200)
    const body = setup.json()
    expect(body.secret).toMatch(/^([A-Z2-7]{4} )+[A-Z2-7]{1,4}$/)
    expect(body.otpauthUrl).toContain('otpauth://totp/VTT%3AKeeper')
    secret = base32Decode(body.secret)

    // Login still works without a code until enrolment is confirmed.
    expect((await login({})).statusCode).toBe(200)

    const bad = await app.inject({
      method: 'POST',
      url: '/api/auth/totp/enable',
      headers: { cookie },
      payload: { code: '000000' === totp(secret, now()) ? '111111' : '000000' },
    })
    expect(bad.statusCode).toBe(401)

    const ok = await app.inject({
      method: 'POST',
      url: '/api/auth/totp/enable',
      headers: { cookie },
      payload: { code: totp(secret, now()) },
    })
    expect(ok.statusCode).toBe(200)
    recovery = ok.json().recoveryCodes
    expect(recovery).toHaveLength(10)
  })

  it('then asks for a code at login, refuses a replay and accepts the next step', async () => {
    const missing = await login({})
    expect(missing.statusCode).toBe(401)
    expect(missing.json().code).toBe('totp_required')

    // The code used to enable is spent: replaying it fails.
    const replay = await login({ code: totp(secret, now()) })
    expect(replay.statusCode).toBe(401)
    expect(replay.json().code).toBe('invalid_totp')

    // The next 30-second step is within the drift window and unused.
    const next = await login({ code: totp(secret, now() + 30) })
    expect(next.statusCode).toBe(200)
    // …and only once.
    expect((await login({ code: totp(secret, now() + 30) })).statusCode).toBe(401)
  })

  it('accepts each recovery code exactly once', async () => {
    const first = await login({ recoveryCode: recovery[0]!.toUpperCase() })
    expect(first.statusCode).toBe(200)
    expect((await login({ recoveryCode: recovery[0]! })).statusCode).toBe(401)
    const status = await app.inject({ method: 'GET', url: '/api/auth/totp', headers: { cookie } })
    expect(status.json()).toEqual({ enabled: true, recoveryCodesLeft: 9 })
  })

  it('turns off only with the password and a fresh code', async () => {
    const withoutCode = await app.inject({
      method: 'POST',
      url: '/api/auth/totp/disable',
      headers: { cookie },
      payload: { password: PASSWORD, code: '123' },
    })
    expect(withoutCode.statusCode).toBe(400)
    // The next step's code was spent at login; a GM would wait for a fresh one.
    // Move the server's clock a minute on instead of sleeping.
    const later = Date.now() + 60_000
    const clock = vi.spyOn(Date, 'now').mockReturnValue(later)
    try {
      const off = await app.inject({
        method: 'POST',
        url: '/api/auth/totp/disable',
        headers: { cookie },
        payload: { password: PASSWORD, code: totp(secret, Math.floor(later / 1000)) },
      })
      expect(off.statusCode).toBe(200)
    } finally {
      clock.mockRestore()
    }
    expect((await login({})).statusCode).toBe(200)
  })
})
