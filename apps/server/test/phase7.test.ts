import type { RtcSignal, Snapshot } from '@vtt/shared'
import type { FastifyInstance } from 'fastify'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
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

const PASSWORD = 'phase seven test password'

type Viewer = { socketId: string; memberId: string }

describe('Phase 7 screen-share signalling', () => {
  let ctx: TestContext
  let app: FastifyInstance
  let url = ''
  let cookie = ''
  let sessionId = ''
  let inviteCode = ''
  const tokens: string[] = []
  const memberIds: string[] = []
  const sockets: ClientSocket[] = []

  const open = async (auth: { cookie?: string; token?: string }) => {
    const socket = openSocket(url, { ...auth, sessionId })
    sockets.push(socket)
    const snapshot = once<Snapshot>(socket, 'snapshot')
    await waitConnected(socket)
    await snapshot
    return socket
  }

  beforeAll(async () => {
    ctx = await createTestApp({ turn: true })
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
      payload: { name: 'Share Keep', description: '' },
    })
    const detail = campaign.json()
    const created = await app.inject({
      method: 'POST',
      url: `/api/campaigns/${detail.campaign.id}/sessions`,
      headers: { cookie },
      payload: { sceneId: detail.scenes[0].id, ttlHours: 24, maxUses: 10 },
    })
    sessionId = created.json().session.id
    inviteCode = created.json().invite.code
    for (const name of ['Ara', 'Bram']) {
      const joined = await app.inject({
        method: 'POST',
        url: `/api/join/${inviteCode}`,
        payload: { displayName: name, guestKey: `guest-phase7-${name.toLowerCase()}` },
      })
      tokens.push(joined.json().memberToken)
      memberIds.push(joined.json().member.id)
    }
  })

  afterEach(async () => {
    for (const socket of sockets.splice(0)) socket.disconnect()
    await new Promise((resolve) => setTimeout(resolve, 80))
  })

  afterAll(async () => {
    await ctx.cleanup()
  })

  it('lets only the GM share, and lists current viewers to the sharer', async () => {
    const ara = await open({ token: tokens[0] })
    const bram = await open({ token: tokens[1] })
    const gm = await open({ cookie })

    const forbidden = once<{ code: string }>(ara, 'error')
    ara.emit('share:start', {})
    expect((await forbidden).code).toBe('forbidden')

    const viewers: Viewer[] = []
    gm.on('share:viewer', (viewer: Viewer) => viewers.push(viewer))
    const araState = once<{ active: boolean; sharer: string | null }>(ara, 'share:state')
    gm.emit('share:start', {})
    const state = await araState
    expect(state).toEqual({ active: true, sharer: gm.id })
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(viewers.map((viewer) => viewer.socketId).sort()).toEqual([ara.id, bram.id].sort())
    expect(viewers.find((viewer) => viewer.socketId === ara.id)?.memberId).toBe(memberIds[0])
  })

  it('relays signalling between the sharer and one viewer only', async () => {
    const ara = await open({ token: tokens[0] })
    const bram = await open({ token: tokens[1] })
    const gm = await open({ cookie })
    gm.emit('share:start', {})
    await once(ara, 'share:state')

    const offer: RtcSignal = { type: 'offer', sdp: 'v=0 fake offer' }
    const toAra = once<{ from: string; data: RtcSignal }>(ara, 'rtc:signal')
    const bramQuiet = noEvent(bram, 'rtc:signal', 200)
    gm.emit('rtc:signal', { to: ara.id!, data: offer })
    expect(await toAra).toEqual({ from: gm.id, data: offer })
    await bramQuiet

    const answer: RtcSignal = { type: 'answer', sdp: 'v=0 fake answer' }
    const toGm = once<{ from: string; data: RtcSignal }>(gm, 'rtc:signal')
    ara.emit('rtc:signal', { to: gm.id!, data: answer })
    expect(await toGm).toEqual({ from: ara.id, data: answer })

    // A viewer cannot use the relay to reach another viewer.
    const refused = once<{ code: string }>(ara, 'error')
    ara.emit('rtc:signal', { to: bram.id!, data: answer })
    expect((await refused).code).toBe('forbidden')
  })

  it('offers a reconnecting viewer a fresh connection without stopping the share', async () => {
    const ara = await open({ token: tokens[0] })
    const gm = await open({ cookie })
    gm.emit('share:start', {})
    await once(ara, 'share:state')

    const left = once<{ socketId: string }>(gm, 'share:viewer-left')
    const oldId = ara.id
    ara.disconnect()
    expect((await left).socketId).toBe(oldId)

    const joined = once<Viewer>(gm, 'share:viewer')
    const gmQuiet = noEvent(gm, 'share:state', 300)
    const again = openSocket(url, { token: tokens[0], sessionId })
    sockets.push(again)
    const state = once<{ active: boolean }>(again, 'share:state')
    await waitConnected(again)
    expect((await joined).socketId).toBe(again.id)
    expect((await state).active).toBe(true)
    await gmQuiet
  })

  it('ends the share for everyone when the sharer disconnects or stops', async () => {
    const ara = await open({ token: tokens[0] })
    const gm = await open({ cookie })
    gm.emit('share:start', {})
    await once(ara, 'share:state')

    const stopped = once<{ active: boolean; sharer: string | null }>(ara, 'share:state')
    gm.emit('share:stop', {})
    expect(await stopped).toEqual({ active: false, sharer: null })

    const gm2 = await open({ cookie })
    gm2.emit('share:start', {})
    await once(ara, 'share:state')
    const ended = once<{ active: boolean }>(ara, 'share:state')
    gm2.disconnect()
    expect((await ended).active).toBe(false)

    const noShare = once<{ code: string }>(ara, 'error')
    ara.emit('rtc:signal', { to: 'nobody', data: { type: 'ice', candidate: null } })
    expect((await noShare).code).toBe('invalid')
  })

  it('mints short-lived TURN credentials for a seated player', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/api/turn',
      headers: { 'x-member-token': tokens[0]! },
    })
    expect(response.statusCode).toBe(200)
    const body = response.json()
    expect(body.enabled).toBe(true)
    const relay = body.iceServers.find((server: { username?: string }) => server.username)
    expect(relay.username).toMatch(new RegExp(`^\\d+:${memberIds[0]}$`))
    expect(relay.credential).toBeTruthy()
  })

  it('refuses TURN credentials to a kicked seat', async () => {
    const gm = await open({ cookie })
    const kicked = once(gm, 'patch')
    gm.emit('member:kick', { memberId: memberIds[1]! })
    await kicked
    const response = await app.inject({
      method: 'GET',
      url: '/api/turn',
      headers: { 'x-member-token': tokens[1]! },
    })
    expect(response.statusCode).toBe(403)
    expect(response.json().code).toBe('banned')
  })
})
