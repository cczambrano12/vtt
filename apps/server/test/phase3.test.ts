import type { Patch, Scene, Snapshot } from '@vtt/shared'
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

const PASSWORD = 'phase three test password'
const GUEST_KEY = 'guest-phase3-0001'

describe('Phase 3 scene calibration over the live room', () => {
  let ctx: TestContext
  let app: FastifyInstance
  let url = ''
  let cookie = ''
  let campaignId = ''
  let sceneId = ''
  let sessionId = ''
  let inviteCode = ''
  let playerToken = ''
  const sockets: ClientSocket[] = []

  const track = (socket: ClientSocket): ClientSocket => {
    sockets.push(socket)
    return socket
  }

  const gmSocket = async () => {
    const socket = track(openSocket(url, { cookie, sessionId }))
    const snapshot = once<Snapshot>(socket, 'snapshot')
    await waitConnected(socket)
    return { socket, snapshot: await snapshot }
  }

  const playerSocket = async () => {
    const socket = track(openSocket(url, { token: playerToken, sessionId }))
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
    expect(setup.statusCode).toBe(201)
    cookie = sessionCookie(setup)

    const campaign = await app.inject({
      method: 'POST',
      url: '/api/campaigns',
      headers: { cookie },
      payload: { name: 'Grid Keep', description: 'Calibration tests.' },
    })
    expect(campaign.statusCode).toBe(201)
    const detail = campaign.json()
    campaignId = detail.campaign.id
    sceneId = detail.scenes[0].id

    const created = await app.inject({
      method: 'POST',
      url: `/api/campaigns/${campaignId}/sessions`,
      headers: { cookie },
      payload: { sceneId, ttlHours: 24, maxUses: 10 },
    })
    expect(created.statusCode).toBe(201)
    sessionId = created.json().session.id
    inviteCode = created.json().invite.code

    const joined = await app.inject({
      method: 'POST',
      url: `/api/join/${inviteCode}`,
      payload: { displayName: 'Ara', guestKey: GUEST_KEY },
    })
    expect(joined.statusCode).toBe(201)
    playerToken = joined.json().memberToken
  })

  afterEach(async () => {
    for (const socket of sockets.splice(0)) socket.disconnect()
    await new Promise((resolve) => setTimeout(resolve, 60))
  })

  afterAll(async () => {
    await ctx.cleanup()
  })

  it('broadcasts an HTTP grid calibration as a normal scene patch', async () => {
    const gm = await gmSocket()
    const player = await playerSocket()
    expect(gm.snapshot.scene.gridType).toBe('square')

    const patchPromise = once<Patch>(player.socket, 'patch')
    const response = await app.inject({
      method: 'PATCH',
      url: `/api/scenes/${sceneId}`,
      headers: { cookie },
      payload: { gridType: 'hex', gridSize: 120, offsetX: 7, offsetY: 11 },
    })
    expect(response.statusCode).toBe(200)

    const patch = await patchPromise
    expect(patch.rev).toBe(player.snapshot.rev + 1)
    const op = patch.ops[0]
    if (!op || op.op !== 'put' || op.coll !== 'scene') throw new Error('expected a scene put')
    const scene = op.data as Scene
    expect(scene.gridType).toBe('hex')
    expect(scene.gridSize).toBe(120)
    expect(scene.offsetX).toBe(7)
    expect(scene.offsetY).toBe(11)
  })

  it('persists the calibrated grid across a resync', async () => {
    const player = await playerSocket()
    const snapshotPromise = once<Snapshot>(player.socket, 'snapshot')
    player.socket.emit('session:join', { code: sessionId })
    const snapshot = await snapshotPromise

    expect(snapshot.scene.gridType).toBe('hex')
    expect(snapshot.scene.gridSize).toBe(120)
    expect(snapshot.scene.offsetX).toBe(7)
  })

  it('kicks sockets when the live scene is deleted', async () => {
    const player = await playerSocket()
    const kickedPromise = once<{ reason: string }>(player.socket, 'kicked')

    const response = await app.inject({
      method: 'DELETE',
      url: `/api/scenes/${sceneId}`,
      headers: { cookie },
    })
    expect(response.statusCode).toBe(204)

    const kicked = await kickedPromise
    expect(kicked.reason.toLowerCase()).toContain('deleted')
  })
})
