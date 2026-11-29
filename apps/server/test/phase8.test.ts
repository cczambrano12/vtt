import { spawnSync } from 'node:child_process'
import type { IncomingMessage } from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { clientAddress, handshakeLimiter } from '../src/realtime/handshake-limit'
import { createTestApp, listen, openSocket, sessionCookie, type TestContext } from './helpers'

const serverRoot = fileURLToPath(new URL('..', import.meta.url))

const request = (remoteAddress: string, forwarded?: string) =>
  ({
    socket: { remoteAddress },
    headers: forwarded ? { 'x-forwarded-for': forwarded } : {},
  }) as unknown as IncomingMessage

describe('client address and handshake limits', () => {
  it('trusts X-Forwarded-For only from loopback (Cloudflare tunnel)', () => {
    expect(clientAddress(request('127.0.0.1', '203.0.113.9, 10.0.0.1'))).toBe('203.0.113.9')
    expect(clientAddress(request('::ffff:127.0.0.1', '198.51.100.4'))).toBe('198.51.100.4')
    // A direct internet client cannot pick its own address.
    expect(clientAddress(request('203.0.113.50', '127.0.0.1'))).toBe('203.0.113.50')
    expect(clientAddress(request('127.0.0.1'))).toBe('127.0.0.1')
  })

  it('allows a burst per address per window, then refuses until the window resets', () => {
    let now = 0
    const allow = handshakeLimiter(3, 1000, () => now)
    expect([allow('a'), allow('a'), allow('a'), allow('a')]).toEqual([true, true, true, false])
    expect(allow('b')).toBe(true)
    now = 1000
    expect(allow('a')).toBe(true)
  })
})

describe('production configuration', () => {
  const start = (extra: Record<string, string>) =>
    spawnSync(process.execPath, ['--import', 'tsx', '-e', "await import('./src/env.ts')"], {
      cwd: serverRoot,
      env: {
        PATH: process.env.PATH ?? '',
        NODE_ENV: 'production',
        DATA_DIR: path.join(serverRoot, '.never-created'),
        APP_URL: 'https://table.example.test',
        ...extra,
      },
      encoding: 'utf8',
    })

  it('refuses weak secrets in production', () => {
    const short = start({ SESSION_SECRET: 'sixteen-chars-ok' })
    expect(short.status).toBe(1)
    expect(short.stderr).toMatch(/SESSION_SECRET must be a real random value of 32\+/)

    const turn = start({
      SESSION_SECRET: 'a'.repeat(48),
      TURN_HOST: 'table.example.test',
      TURN_SECRET: 'short',
    })
    expect(turn.status).toBe(1)
    expect(turn.stderr).toMatch(/TURN_SECRET must be 16\+/)
  })

  it('starts with real secrets', () => {
    const ok = start({ SESSION_SECRET: 'a'.repeat(48) })
    expect(ok.status, ok.stderr).toBe(0)
  })
})

describe('boot maintenance and health', () => {
  let ctx: TestContext
  let app: FastifyInstance

  beforeAll(async () => {
    ctx = await createTestApp()
    app = ctx.app
  })

  afterAll(async () => {
    await ctx.cleanup()
  })

  it('prunes rolls of sessions that ended before the retention window only', async () => {
    const { sqlite } = await import('../src/db/client')
    const { pruneOldRolls } = await import('../src/db/maintenance')
    const now = Date.now()
    const day = 86_400_000
    sqlite.exec(`
      insert into campaigns (id, name, description, system_id, created_at) values ('cmp_p', 'P', '', 'shadowdark', 0);
      insert into scenes (id, campaign_id, name, sort, grid_type, grid_size, offset_x, offset_y, width, height, ambient_light, created_at, updated_at)
        values ('scn_p', 'cmp_p', 'S', 0, 'square', 100, 0, 0, 1000, 1000, 0, 0, 0);
      insert into sessions (id, campaign_id, scene_id, status, rev, created_at, ended_at) values
        ('ses_old', 'cmp_p', 'scn_p', 'ended', 0, 0, ${now - 120 * day}),
        ('ses_recent', 'cmp_p', 'scn_p', 'ended', 0, 0, ${now - 10 * day}),
        ('ses_live', 'cmp_p', 'scn_p', 'live', 0, 0, null);
    `)
    const insert = sqlite.prepare(
      `insert into rolls (id, session_id, member_id, request_id, formula, results, total, secret, created_at)
       values (?, ?, 'mem_x', ?, '1d20', '{}', 10, 0, 0)`,
    )
    for (const session of ['ses_old', 'ses_recent', 'ses_live']) {
      insert.run(`rol_${session}`, session, `req_${session}`)
    }

    expect(pruneOldRolls(90, now)).toEqual({ rolls: 1, chat: 0 })
    const left = (sqlite.prepare('select session_id from rolls').all() as { session_id: string }[])
      .map((row) => row.session_id)
      .sort()
    expect(left).toEqual(['ses_live', 'ses_recent'])
  })

  it('reports a per-process instance id', async () => {
    const first = (await app.inject({ method: 'GET', url: '/api/health' })).json()
    const second = (await app.inject({ method: 'GET', url: '/api/health' })).json()
    expect(first.instance).toMatch(/^[0-9a-f-]{36}$/)
    expect(second.instance).toBe(first.instance)
  })

  it('builds a same-origin CSP without third parties', async () => {
    const { cspDirectives } = await import('../src/app')
    const csp = cspDirectives()
    expect(csp.scriptSrc).toEqual(["'self'"])
    expect(csp.connectSrc).toEqual(["'self'", 'ws://localhost:5173'])
    expect(csp.styleSrcAttr).toEqual(["'unsafe-inline'"])
    // Plain-HTTP APP_URL: no upgrade-insecure-requests (it would break a LAN table).
    expect(csp.upgradeInsecureRequests).toBeUndefined()
    const origins = Object.values(csp).flat()
    expect(origins.every((value) => !/^https?:\/\//.test(value))).toBe(true)
  })

  it('keeps the socket handshake working (limits are off in tests)', async () => {
    const url = await listen(app)
    const setup = await app.inject({
      method: 'POST',
      url: '/api/auth/setup',
      payload: { name: 'Keeper', password: 'phase eight test password' },
    })
    const socket = openSocket(url, { cookie: sessionCookie(setup), sessionId: 'ses_live' })
    const outcome = await new Promise<string>((resolve) => {
      socket.once('connect', () => resolve('connect'))
      socket.once('connect_error', (error) => resolve(error.message))
    })
    socket.disconnect()
    // The handshake got past the limiter to identity checks (the session is
    // not one this GM can open, but that is a different error).
    expect(outcome).not.toBe('rate_limited')
  })
})
