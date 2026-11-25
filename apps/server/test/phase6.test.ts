import type { Member, Patch, RollResult, Snapshot } from '@vtt/shared'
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

const PASSWORD = 'phase six test password'

let seq = 0
const requestId = () => `req_${Date.now().toString(36)}_${(seq++).toString(36).padStart(4, '0')}`

describe('Phase 6 server-authoritative dice', () => {
  let ctx: TestContext
  let app: FastifyInstance
  let url = ''
  let cookie = ''
  let sessionId = ''
  let inviteCode = ''
  let playerToken = ''
  let playerMemberId = ''
  let otherToken = ''
  const sockets: ClientSocket[] = []

  const open = async (auth: { cookie?: string; token?: string }) => {
    const socket = openSocket(url, { ...auth, sessionId })
    sockets.push(socket)
    const snapshot = once<Snapshot>(socket, 'snapshot')
    await waitConnected(socket)
    return { socket, snapshot: await snapshot }
  }

  const roll = async (socket: ClientSocket, payload: Record<string, unknown>) => {
    const result = once<{ roll: RollResult }>(socket, 'roll:result')
    socket.emit('roll:request', { requestId: requestId(), secret: false, ...payload } as never)
    return (await result).roll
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
      payload: { name: 'Dice Keep', description: '' },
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
    const joined = await app.inject({
      method: 'POST',
      url: `/api/join/${inviteCode}`,
      payload: { displayName: 'Ara', guestKey: 'guest-phase6-0001' },
    })
    playerToken = joined.json().memberToken
    playerMemberId = joined.json().member.id
    const other = await app.inject({
      method: 'POST',
      url: `/api/join/${inviteCode}`,
      payload: { displayName: 'Bram', guestKey: 'guest-phase6-0002' },
    })
    otherToken = other.json().memberToken
  })

  afterEach(async () => {
    for (const socket of sockets.splice(0)) socket.disconnect()
    await new Promise((resolve) => setTimeout(resolve, 60))
  })

  afterAll(async () => {
    await ctx.cleanup()
  })

  it('rolls on the server and shows everyone the same faces', async () => {
    const gm = await open({ cookie })
    const player = await open({ token: playerToken })
    const seenByGm = once<{ roll: RollResult }>(gm.socket, 'roll:result')
    const result = await roll(player.socket, { formula: '2d20kh1 + 3', label: 'Attack' })

    expect(result.formula).toBe('2d20kh1+3')
    expect(result.label).toBe('Attack')
    expect(result.memberId).toBe(playerMemberId)
    expect(result.dice).toHaveLength(2)
    for (const die of result.dice) {
      expect(die.sides).toBe(20)
      expect(die.face).toBeGreaterThanOrEqual(1)
      expect(die.face).toBeLessThanOrEqual(20)
    }
    expect(result.dice.filter((die) => die.dropped)).toHaveLength(1)
    const kept = result.dice.find((die) => !die.dropped)!
    expect(kept.face).toBe(Math.max(...result.dice.map((die) => die.face)))
    expect(result.total).toBe(kept.face + 3)
    expect(result.theme).toBe('ruby')
    expect((await seenByGm).roll).toEqual(result)
  })

  it('returns the stored roll when a request is retried', async () => {
    const player = await open({ token: playerToken })
    const id = requestId()
    const first = once<{ roll: RollResult }>(player.socket, 'roll:result')
    player.socket.emit('roll:request', { requestId: id, formula: '3d6', secret: false, label: '' })
    const original = (await first).roll

    // A reconnecting client sends the same request again.
    const retried = await open({ token: playerToken })
    const gm = await open({ cookie })
    const quiet = noEvent(gm.socket, 'roll:result', 250)
    const second = once<{ roll: RollResult }>(retried.socket, 'roll:result')
    retried.socket.emit('roll:request', { requestId: id, formula: '3d6', secret: false, label: '' })
    expect((await second).roll).toEqual(original)
    // The retry is answered to the requester only; nobody sees a second roll.
    await quiet
  })

  it('refuses a request id that belongs to someone else', async () => {
    const player = await open({ token: playerToken })
    const other = await open({ token: otherToken })
    const id = requestId()
    const first = once<{ roll: RollResult }>(player.socket, 'roll:result')
    player.socket.emit('roll:request', { requestId: id, formula: 'd6', secret: false, label: '' })
    await first
    const error = once<{ code: string }>(other.socket, 'error')
    other.socket.emit('roll:request', { requestId: id, formula: 'd6', secret: false, label: '' })
    expect((await error).code).toBe('invalid')
  })

  it('sends secret rolls only to the GM and the roller', async () => {
    const gm = await open({ cookie })
    const player = await open({ token: playerToken })
    const other = await open({ token: otherToken })

    const gmSecret = await (async () => {
      const playerQuiet = noEvent(player.socket, 'roll:result', 250)
      const result = await roll(gm.socket, { formula: '1d20', secret: true })
      await playerQuiet
      return result
    })()
    expect(gmSecret.secret).toBe(true)

    const toGm = once<{ roll: RollResult }>(gm.socket, 'roll:result')
    const otherQuiet = noEvent(other.socket, 'roll:result', 250)
    const playerSecret = await roll(player.socket, { formula: '1d6', secret: true })
    expect((await toGm).roll.id).toBe(playerSecret.id)
    await otherQuiet

    // History respects the same rule.
    const otherHistory = once<Snapshot>(other.socket, 'snapshot')
    other.socket.emit('session:join', { code: sessionId })
    const ids = (await otherHistory).recentRolls.map((entry) => entry.id)
    expect(ids).not.toContain(gmSecret.id)
    expect(ids).not.toContain(playerSecret.id)

    const gmHistory = once<Snapshot>(gm.socket, 'snapshot')
    gm.socket.emit('session:join', { code: sessionId })
    const gmIds = (await gmHistory).recentRolls.map((entry) => entry.id)
    expect(gmIds).toContain(gmSecret.id)
    expect(gmIds).toContain(playerSecret.id)
  })

  it('rejects bad formulas with a readable message', async () => {
    const player = await open({ token: playerToken })
    const error = once<{ code: string; message: string }>(player.socket, 'error')
    player.socket.emit('roll:request', {
      requestId: requestId(),
      formula: '99d6',
      secret: false,
      label: '',
    })
    const received = await error
    expect(received.code).toBe('invalid')
    expect(received.message).toMatch(/At most 50 dice/)
  })

  it('lets a member pick a dice theme that their rolls then carry', async () => {
    const gm = await open({ cookie })
    const player = await open({ token: playerToken })
    const patch = once<Patch>(gm.socket, 'patch')
    player.socket.emit('member:update', { diceTheme: 'emerald' })
    const op = (await patch).ops[0] as { coll: string; data: Member }
    expect(op.coll).toBe('members')
    expect(op.data.diceTheme).toBe('emerald')

    const seen = once<{ roll: RollResult }>(gm.socket, 'roll:result')
    await roll(player.socket, { formula: 'd8' })
    expect((await seen).roll.theme).toBe('emerald')

    const error = once<{ code: string }>(player.socket, 'error')
    player.socket.emit('member:update', { diceTheme: 'plaid' })
    expect((await error).code).toBe('invalid')
  })

  it('rate-limits rolling on its own budget', async () => {
    const other = await open({ token: otherToken })
    const errors: string[] = []
    other.socket.on('error', ({ code }: { code: string }) => errors.push(code))
    for (let index = 0; index < 25; index++) {
      other.socket.emit('roll:request', {
        requestId: requestId(),
        formula: 'd4',
        secret: false,
        label: '',
      })
    }
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(errors.filter((code) => code === 'rate_limited').length).toBeGreaterThanOrEqual(5)

    // Token and wall edits still have their own budget.
    const moved = once<{ code: string }>(other.socket, 'error')
    other.socket.emit('token:move', { id: 'tok_missing', x: 1, y: 1 })
    expect((await moved).code).toBe('not_found')
  })
})
