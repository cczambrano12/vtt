import type { Light, Patch, Snapshot, Token } from '@vtt/shared'
import type { FastifyInstance } from 'fastify'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import {
  createTestApp,
  listen,
  once,
  openSocket,
  sessionCookie,
  waitConnected,
  type ClientSocket,
  type TestContext,
} from './helpers'

const PASSWORD = 'phase five test password'

describe('Phase 5 lights over the live room', () => {
  let ctx: TestContext
  let app: FastifyInstance
  let url = ''
  let cookie = ''
  let sessionId = ''
  let playerToken = ''
  let playerMemberId = ''
  const sockets: ClientSocket[] = []

  const open = async (auth: { cookie?: string; token?: string }) => {
    const socket = openSocket(url, { ...auth, sessionId })
    sockets.push(socket)
    const snapshot = once<Snapshot>(socket, 'snapshot')
    await waitConnected(socket)
    return { socket, snapshot: await snapshot }
  }

  beforeAll(async () => {
    ctx = await createTestApp()
    app = ctx.app
    url = await listen(app)
    const setup = await app.inject({
      method: 'POST',
      url: '/api/auth/setup',
      payload: { name: 'Keeper', password: PASSWORD },
    })
    cookie = sessionCookie(setup)
    const campaign = await app.inject({
      method: 'POST',
      url: '/api/campaigns',
      headers: { cookie },
      payload: { name: 'Dark Keep', description: '' },
    })
    const detail = campaign.json()
    const created = await app.inject({
      method: 'POST',
      url: `/api/campaigns/${detail.campaign.id}/sessions`,
      headers: { cookie },
      payload: { sceneId: detail.scenes[0].id, ttlHours: 24, maxUses: 10 },
    })
    sessionId = created.json().session.id
    const joined = await app.inject({
      method: 'POST',
      url: `/api/join/${created.json().invite.code}`,
      payload: { displayName: 'Ara', guestKey: 'guest-phase5-0001' },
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

  it('starts dark and lets the GM brighten the scene', async () => {
    const gm = await open({ cookie })
    expect(gm.snapshot.scene.ambientLight).toBe(0)
    const patch = once<Patch>(gm.socket, 'patch')
    gm.socket.emit('scene:update', { patch: { ambientLight: 0.25 } })
    const op = (await patch).ops[0] as { data: { ambientLight: number } }
    expect(op.data.ambientLight).toBe(0.25)
  })

  it('saves, moves and removes a static light', async () => {
    const gm = await open({ cookie })
    const player = await open({ token: playerToken })
    const saved = once<Patch>(player.socket, 'patch')
    gm.socket.emit('light:save', {
      light: { x: 500, y: 500, radius: 600, color: '#ffb35c', intensity: 1, enabled: true },
    })
    const light = ((await saved).ops[0] as { data: Light }).data

    const moved = once<Patch>(player.socket, 'patch')
    gm.socket.emit('light:save', { light: { ...light, x: 900 } })
    const after = ((await moved).ops[0] as { data: Light }).data
    expect(after.id).toBe(light.id)
    expect(after.x).toBe(900)
    expect(after.createdAt).toBe(light.createdAt)

    const forbidden = once<{ code: string }>(player.socket, 'error')
    player.socket.emit('light:remove', { id: light.id })
    expect((await forbidden).code).toBe('forbidden')

    const removed = once<Patch>(player.socket, 'patch')
    gm.socket.emit('light:remove', { id: light.id })
    expect((await removed).ops[0]).toEqual({ op: 'del', coll: 'lights', id: light.id })
  })

  it('caps the light a player gives their own token at 60 ft', async () => {
    const gm = await open({ cookie })
    const player = await open({ token: playerToken })
    const added = once<Patch>(gm.socket, 'patch')
    gm.socket.emit('token:add', {
      token: {
        name: 'Ara',
        kind: 'pc',
        assetId: null,
        x: 300,
        y: 300,
        w: 90,
        h: 90,
        rotation: 0,
        z: 0,
        locked: false,
        ownerMemberId: playerMemberId,
        stats: {},
        conditions: [],
        light: null,
      },
    })
    const token = ((await added).ops[0] as { data: Token }).data

    const lit = once<Patch>(gm.socket, 'patch')
    player.socket.emit('token:update', {
      id: token.id,
      patch: { light: { enabled: true, radius: 50_000, color: '#ffb35c', intensity: 1 } },
    })
    const scene = gm.snapshot.scene
    const sixtyFeet = (60 / 5) * scene.gridSize
    expect(((await lit).ops[0] as { data: Token }).data.light?.radius).toBe(sixtyFeet)

    // The GM is not capped.
    const gmLit = once<Patch>(gm.socket, 'patch')
    gm.socket.emit('token:update', {
      id: token.id,
      patch: { light: { enabled: true, radius: 50_000, color: '#ffb35c', intensity: 1 } },
    })
    expect(((await gmLit).ops[0] as { data: Token }).data.light?.radius).toBe(50_000)
  })
})
