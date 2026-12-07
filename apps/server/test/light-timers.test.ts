import {
  LIGHT_DEFAULT_DURATION_MS,
  LIGHT_FADE_MS,
  lightFade,
  type Patch,
  type PatchOp,
  type Snapshot,
  type Token,
  type TokenCreate,
  type TokenLight,
} from '@vtt/shared'
import type { FastifyInstance } from 'fastify'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { lightTimerOps, relitLight, timedLight } from '../src/realtime/light-timers'
import {
  createTestApp,
  listen,
  noEvent,
  once,
  openSocket,
  sessionCookie,
  waitConnected,
  type ClientSocket,
  type TestContext,
} from './helpers'

const torch: TokenLight = { enabled: true, radius: 300, color: '#ffb35c', intensity: 1 }

const tokenInput = (overrides: Partial<TokenCreate> = {}): TokenCreate => ({
  name: 'Ara',
  kind: 'pc',
  assetId: null,
  x: 150,
  y: 150,
  w: 90,
  h: 90,
  rotation: 0,
  z: 0,
  locked: false,
  ownerMemberId: null,
  stats: {},
  conditions: [],
  light: null,
  ...overrides,
})

describe('light timer rules', () => {
  it('starts an hour when lit and keeps the timer through edits', () => {
    const lit = timedLight(null, torch, 1_000)
    expect(lit).toMatchObject({
      durationMs: LIGHT_DEFAULT_DURATION_MS,
      expiresAt: 1_000 + LIGHT_DEFAULT_DURATION_MS,
    })

    const recoloured = timedLight(lit, { ...torch, color: '#ffffff', expiresAt: 9e15 }, 50_000)
    expect(recoloured?.expiresAt).toBe(lit?.expiresAt)

    const off = timedLight(lit, { ...torch, enabled: false }, 60_000)
    expect(off?.expiresAt).toBeNull()

    const relit = timedLight(off, torch, 70_000)
    expect(relit?.expiresAt).toBe(70_000 + LIGHT_DEFAULT_DURATION_MS)
    expect(timedLight(lit, null, 80_000)).toBeNull()
  })

  it('leaves an endless light endless through edits and relighting', () => {
    const endless = relitLight(torch, null, 1_000)
    expect(endless).toMatchObject({ durationMs: null, expiresAt: null })
    const recoloured = timedLight(endless, { ...torch, color: '#ffffff' }, 2_000)
    expect(recoloured).toMatchObject({ durationMs: null, expiresAt: null })
    const off = timedLight(recoloured, { ...torch, enabled: false }, 3_000)
    expect(timedLight(off, torch, 4_000)).toMatchObject({ durationMs: null, expiresAt: null })
    expect(
      lightTimerOps([{ ...(tokenInput() as unknown as Token), id: 'e', light: endless }], 9e12),
    ).toEqual([])
  })

  it('dims over the last five minutes', () => {
    expect(lightFade({}, 0)).toBe(1)
    expect(lightFade({ expiresAt: 1_000_000 }, 1_000_000 - LIGHT_FADE_MS - 1)).toBe(1)
    expect(lightFade({ expiresAt: 1_000_000 }, 1_000_000 - LIGHT_FADE_MS / 2)).toBeCloseTo(0.5)
    expect(lightFade({ expiresAt: 1_000_000 }, 1_000_000)).toBe(0)
  })

  it('removes burnt-out lights and times untimed ones', () => {
    const base = tokenInput() as unknown as Token
    const dataOf = (op: PatchOp | undefined) => (op?.op === 'put' ? (op.data as Token) : null)
    const tokens = [
      { ...base, id: 'a', light: { ...torch, expiresAt: 500 } },
      { ...base, id: 'b', light: { ...torch, expiresAt: 5_000 } },
      { ...base, id: 'c', light: { ...torch } },
      { ...base, id: 'd', light: { ...torch, enabled: false } },
    ]
    const ops = lightTimerOps(tokens, 1_000)
    expect(ops.map((op) => op.id)).toEqual(['a', 'c'])
    expect(dataOf(ops[0])?.light).toBeNull()
    expect(dataOf(ops[1])?.light?.expiresAt).toBe(1_000 + LIGHT_DEFAULT_DURATION_MS)
  })
})

describe('token light timers over the socket', () => {
  let ctx: TestContext
  let app: FastifyInstance
  let url = ''
  let cookie = ''
  let sessionId = ''
  let playerToken = ''
  let playerMemberId = ''
  const sockets: ClientSocket[] = []

  const connect = async (auth: { cookie?: string; token?: string }) => {
    const socket = openSocket(url, { ...auth, sessionId })
    sockets.push(socket)
    const snapshot = once<Snapshot>(socket, 'snapshot')
    await waitConnected(socket)
    return { socket, snapshot: await snapshot }
  }

  const tokenPut = async (socket: ClientSocket, send: () => void): Promise<Token> => {
    const patch = once<Patch>(socket, 'patch')
    send()
    const op = (await patch).ops[0]
    if (!op || op.op !== 'put' || op.coll !== 'tokens') throw new Error('expected a token put')
    return op.data as Token
  }

  beforeAll(async () => {
    ctx = await createTestApp()
    app = ctx.app
    url = await listen(app)
    const setup = await app.inject({
      method: 'POST',
      url: '/api/auth/setup',
      payload: { name: 'Keeper', password: 'light timer test password' },
    })
    cookie = sessionCookie(setup)
    const campaign = (
      await app.inject({
        method: 'POST',
        url: '/api/campaigns',
        headers: { cookie },
        payload: { name: 'Torchlight', description: 'Light timers.' },
      })
    ).json()
    const created = await app.inject({
      method: 'POST',
      url: `/api/campaigns/${campaign.campaign.id}/sessions`,
      headers: { cookie },
      payload: { sceneId: campaign.scenes[0].id, ttlHours: 24, maxUses: 10 },
    })
    sessionId = created.json().session.id
    const joined = await app.inject({
      method: 'POST',
      url: `/api/join/${created.json().invite.code}`,
      payload: { displayName: 'Ara', guestKey: 'guest-lighttimer-0001' },
    })
    playerToken = joined.json().memberToken
    playerMemberId = joined.json().member.id
  })

  afterEach(async () => {
    for (const socket of sockets.splice(0)) socket.disconnect()
    await new Promise((resolve) => setTimeout(resolve, 60))
  })

  afterAll(async () => {
    await ctx.cleanup()
  })

  it('times lights on the server, lets only the GM reset them, and burns them out', async () => {
    const gm = await connect({ cookie })
    expect(gm.snapshot.serverNow).toBeTypeOf('number')

    const before = Date.now()
    const token = await tokenPut(gm.socket, () =>
      gm.socket.emit('token:add', {
        token: tokenInput({ ownerMemberId: playerMemberId, light: { ...torch, expiresAt: 1 } }),
      }),
    )
    const expiresAt = token.light?.expiresAt ?? 0
    expect(expiresAt).toBeGreaterThanOrEqual(before + LIGHT_DEFAULT_DURATION_MS)
    expect(expiresAt).toBeLessThanOrEqual(Date.now() + LIGHT_DEFAULT_DURATION_MS)

    // The owner recolours it and tries to refill it: the timer stays.
    const player = await connect({ token: playerToken })
    const recoloured = await tokenPut(gm.socket, () =>
      player.socket.emit('token:update', {
        id: token.id,
        patch: { light: { ...torch, color: '#ffffff', durationMs: 600_000_000, expiresAt: 9e15 } },
      }),
    )
    expect(recoloured.light).toMatchObject({ color: '#ffffff', expiresAt })
    expect(recoloured.light?.durationMs).toBe(LIGHT_DEFAULT_DURATION_MS)

    const refused = once<{ code: string }>(player.socket, 'error')
    player.socket.emit('token:lightTimer', { id: token.id, durationMs: 10 * 60_000 })
    expect((await refused).code).toBe('forbidden')

    const shortened = await tokenPut(gm.socket, () =>
      gm.socket.emit('token:lightTimer', { id: token.id, durationMs: 10 * 60_000 }),
    )
    expect(shortened.light?.durationMs).toBe(10 * 60_000)
    expect(shortened.light?.expiresAt).toBeLessThan(expiresAt)

    const reset = await tokenPut(gm.socket, () =>
      gm.socket.emit('token:lightTimer', { id: token.id, durationMs: LIGHT_DEFAULT_DURATION_MS }),
    )
    expect(reset.light?.expiresAt).toBeGreaterThanOrEqual(expiresAt)

    // Endless: survives the sweep, then the reset gives it an hour again.
    const endless = await tokenPut(gm.socket, () =>
      gm.socket.emit('token:lightTimer', { id: token.id, durationMs: null }),
    )
    expect(endless.light).toMatchObject({ durationMs: null, expiresAt: null })
    const { sweepLightTimers: sweep } = await import('../src/realtime/registry')
    const quiet = noEvent(gm.socket, 'patch', 200)
    sweep(Date.now() + 30 * LIGHT_DEFAULT_DURATION_MS)
    await quiet
    await tokenPut(gm.socket, () =>
      gm.socket.emit('token:lightTimer', { id: token.id, durationMs: LIGHT_DEFAULT_DURATION_MS }),
    )

    // An hour and a bit later the light is gone for everyone.
    const burnt = once<Patch>(player.socket, 'patch')
    const gmBurnt = once<Patch>(gm.socket, 'patch')
    // Imported after createTestApp: the registry must share the app's database.
    const { sweepLightTimers } = await import('../src/realtime/registry')
    sweepLightTimers(Date.now() + LIGHT_DEFAULT_DURATION_MS + 1_000)
    const op = (await gmBurnt).ops.find((entry) => entry.id === token.id)
    expect(op?.op === 'put' && (op.data as Token).light).toBeNull()
    await burnt

    const again = await connect({ cookie })
    expect(again.snapshot.tokens.find((entry) => entry.id === token.id)?.light).toBeNull()
  })
})
