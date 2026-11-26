import type { Patch, Snapshot, Token, TokenCreate, Wall, WallCreate } from '@vtt/shared'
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

const PASSWORD = 'phase four test password'
const GUEST_KEY = 'guest-phase4-0001'
const OTHER_GUEST_KEY = 'guest-phase4-0002'

const wallInput = (
  points: [number, number][],
  overrides: Partial<WallCreate> = {},
): WallCreate => ({
  points,
  kind: 'wall',
  open: false,
  blocksLight: true,
  blocksMove: true,
  secret: false,
  ...overrides,
})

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

const hexId = (seed: number) => `wal_${seed.toString(16).padStart(20, '0')}`

describe('Phase 4 walls, movement blocking and table control', () => {
  let ctx: TestContext
  let app: FastifyInstance
  let url = ''
  let cookie = ''
  let sessionId = ''
  let inviteCode = ''
  let playerToken = ''
  let playerMemberId = ''
  let otherToken = ''
  let otherMemberId = ''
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

  const playerSocket = async (token = playerToken) => {
    const socket = track(openSocket(url, { token, sessionId }))
    const snapshot = once<Snapshot>(socket, 'snapshot')
    await waitConnected(socket)
    return { socket, snapshot: await snapshot }
  }

  const addToken = async (gm: ClientSocket, overrides: Partial<TokenCreate>): Promise<Token> => {
    const patch = once<Patch>(gm, 'patch')
    gm.emit('token:add', { token: tokenInput(overrides) })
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
      payload: { name: 'Keeper', password: PASSWORD },
    })
    cookie = sessionCookie(setup)

    const campaign = await app.inject({
      method: 'POST',
      url: '/api/campaigns',
      headers: { cookie },
      payload: { name: 'Wall Keep', description: 'Wall tests.' },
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
      payload: { displayName: 'Ara', guestKey: GUEST_KEY },
    })
    playerToken = joined.json().memberToken
    playerMemberId = joined.json().member.id

    const other = await app.inject({
      method: 'POST',
      url: `/api/join/${inviteCode}`,
      payload: { displayName: 'Bram', guestKey: OTHER_GUEST_KEY },
    })
    otherToken = other.json().memberToken
    otherMemberId = other.json().member.id
  })

  afterEach(async () => {
    for (const socket of sockets.splice(0)) socket.disconnect()
    await new Promise((resolve) => setTimeout(resolve, 60))
  })

  afterAll(async () => {
    await ctx.cleanup()
  })

  it('commits a wall batch as one patch and one revision', async () => {
    const gm = await gmSocket()
    const player = await playerSocket()

    const patchPromise = once<Patch>(player.socket, 'patch')
    gm.socket.emit('walls:batch', {
      put: [
        wallInput(
          [
            [1000, 1000],
            [1200, 1000],
          ],
          { id: hexId(1) },
        ),
        wallInput(
          [
            [1200, 1000],
            [1200, 1200],
          ],
          { id: hexId(2) },
        ),
      ],
      del: [],
    })
    const patch = await patchPromise
    expect(patch.rev).toBe(player.snapshot.rev + 1)
    expect(patch.ops.map((op) => op.id)).toEqual([hexId(1), hexId(2)])

    // Undo of the second wall plus an already-deleted id: one patch, no error.
    const undoPromise = once<Patch>(player.socket, 'patch')
    const quiet = noEvent(gm.socket, 'error', 200)
    gm.socket.emit('walls:batch', { put: [], del: [hexId(2), hexId(99)] })
    const undo = await undoPromise
    await quiet
    expect(undo.ops).toEqual([{ op: 'del', coll: 'walls', id: hexId(2) }])

    const reload = once<Snapshot>(player.socket, 'snapshot')
    player.socket.emit('session:join', { code: sessionId })
    const walls = (await reload).walls.map((wall) => wall.id)
    expect(walls).toContain(hexId(1))
    expect(walls).not.toContain(hexId(2))
  })

  it('rejects duplicate ids in a batch and batches from players', async () => {
    const gm = await gmSocket()
    const duplicate = once<{ code: string }>(gm.socket, 'error')
    gm.socket.emit('walls:batch', {
      put: [
        wallInput(
          [
            [0, 0],
            [10, 0],
          ],
          { id: hexId(5) },
        ),
        wallInput(
          [
            [0, 0],
            [0, 10],
          ],
          { id: hexId(5) },
        ),
      ],
      del: [],
    })
    expect((await duplicate).code).toBe('invalid')

    const player = await playerSocket()
    const forbidden = once<{ code: string }>(player.socket, 'error')
    player.socket.emit('walls:batch', {
      put: [
        wallInput([
          [0, 0],
          [10, 0],
        ]),
      ],
      del: [],
    })
    expect((await forbidden).code).toBe('forbidden')
  })

  it('stops a player at a closed door and lets them through once it opens', async () => {
    const gm = await gmSocket()
    const player = await playerSocket()

    // A door across x = 300 between y = 0 and y = 400.
    const doorPatch = once<Patch>(gm.socket, 'patch')
    gm.socket.emit('wall:save', {
      wall: wallInput(
        [
          [300, 0],
          [300, 400],
        ],
        { kind: 'door' },
      ),
    })
    const doorOp = (await doorPatch).ops[0]
    const door = (doorOp as { data: Wall }).data

    const token = await addToken(gm.socket, { ownerMemberId: playerMemberId, x: 250, y: 150 })

    const blocked = once<{ code: string; message: string }>(player.socket, 'error')
    const noPatch = noEvent(gm.socket, 'patch', 200)
    player.socket.emit('token:move', { id: token.id, x: 350, y: 150 })
    const error = await blocked
    await noPatch
    expect(error.code).toBe('forbidden')
    expect(error.message).toMatch(/door/i)

    const opened = once<Patch>(player.socket, 'patch')
    gm.socket.emit('door:toggle', { id: door.id, open: true })
    await opened

    const moved = once<Patch>(gm.socket, 'patch')
    player.socket.emit('token:move', { id: token.id, x: 350, y: 150 })
    const op = (await moved).ops[0] as { data: Token }
    expect(op.data.x).toBe(350)

    // Close it again: the GM still walks straight through.
    const closed = once<Patch>(gm.socket, 'patch')
    gm.socket.emit('door:toggle', { id: door.id, open: false })
    await closed
    const gmMove = once<Patch>(gm.socket, 'patch')
    gm.socket.emit('token:move', { id: token.id, x: 250, y: 150 })
    expect(((await gmMove).ops[0] as { data: Token }).data.x).toBe(250)
  })

  it('shows a secret door to the GM and a plain wall to players until it opens', async () => {
    const gm = await gmSocket()
    const player = await playerSocket()
    const id = hexId(40)
    const points: [number, number][] = [
      [600, 0],
      [600, 400],
    ]

    const gmSaved = once<Patch>(gm.socket, 'patch')
    const playerSaved = once<Patch>(player.socket, 'patch')
    gm.socket.emit('wall:save', { wall: wallInput(points, { id, kind: 'door', secret: true }) })
    expect((await gmSaved).ops[0]).toMatchObject({ data: { kind: 'door', secret: true } })
    expect((await playerSaved).ops[0]).toMatchObject({ data: { kind: 'wall', secret: false } })

    // A fresh snapshot is redacted the same way.
    const reload = await playerSocket()
    expect(reload.snapshot.walls.find((wall) => wall.id === id)).toMatchObject({
      kind: 'wall',
      secret: false,
    })
    const gmReload = await gmSocket()
    expect(gmReload.snapshot.walls.find((wall) => wall.id === id)).toMatchObject({
      kind: 'door',
      secret: true,
    })

    // Bumping into it does not give it away.
    const token = await addToken(gm.socket, { ownerMemberId: playerMemberId, x: 550, y: 150 })
    const blocked = once<{ code: string; message: string }>(player.socket, 'error')
    player.socket.emit('token:move', { id: token.id, x: 650, y: 150 })
    expect((await blocked).message).not.toMatch(/door/i)

    // Opened, it is an ordinary open door; closed again, a wall.
    const opened = once<Patch>(player.socket, 'patch')
    gm.socket.emit('door:toggle', { id, open: true })
    expect((await opened).ops[0]).toMatchObject({
      data: { kind: 'door', open: true, secret: false },
    })
    const closed = once<Patch>(player.socket, 'patch')
    gm.socket.emit('door:toggle', { id, open: false })
    expect((await closed).ops[0]).toMatchObject({ data: { kind: 'wall', secret: false } })

    // Only doors can be secret.
    const windowSaved = once<Patch>(gm.socket, 'patch')
    gm.socket.emit('wall:save', {
      wall: wallInput(points, { id: hexId(41), kind: 'window', secret: true }),
    })
    expect((await windowSaved).ops[0]).toMatchObject({ data: { secret: false } })
  })

  it('moves a group in one patch and reports the token a wall stopped', async () => {
    const gm = await gmSocket()
    const player = await playerSocket()

    // A wall across x = 2000; one token on each side of the drag.
    const wallPatch = once<Patch>(gm.socket, 'patch')
    gm.socket.emit('wall:save', {
      wall: wallInput([
        [2000, 1500],
        [2000, 1900],
      ]),
    })
    await wallPatch
    const left = await addToken(gm.socket, { ownerMemberId: playerMemberId, x: 1950, y: 1600 })
    const right = await addToken(gm.socket, { ownerMemberId: playerMemberId, x: 2100, y: 1600 })

    const patchPromise = once<Patch>(gm.socket, 'patch')
    const errorPromise = once<{ code: string }>(player.socket, 'error')
    player.socket.emit('token:moveMany', {
      moves: [
        { id: left.id, x: 2050, y: 1700 },
        { id: right.id, x: 2200, y: 1700 },
      ],
    })
    const patch = await patchPromise
    expect(patch.ops.map((op) => op.id)).toEqual([right.id])
    expect((await errorPromise).code).toBe('forbidden')

    const groupPromise = once<Patch>(gm.socket, 'patch')
    gm.socket.emit('token:moveMany', {
      moves: [
        { id: left.id, x: 2050, y: 1800 },
        { id: right.id, x: 2250, y: 1800 },
      ],
    })
    const group = await groupPromise
    expect(group.ops).toHaveLength(2)
    expect(group.rev).toBe(patch.rev + 1)
  })

  it('kicks a player, drops their seat everywhere and refuses it afterwards', async () => {
    const gm = await gmSocket()
    const other = await playerSocket(otherToken)
    const player = await playerSocket()

    const kicked = once<{ reason: string }>(other.socket, 'kicked')
    const dropped = new Promise<Patch>((resolve) => {
      player.socket.on('patch', (patch: Patch) => {
        if (patch.ops.some((op) => op.coll === 'members' && op.id === otherMemberId)) {
          resolve(patch)
        }
      })
    })
    gm.socket.emit('member:kick', { memberId: otherMemberId })
    expect((await kicked).reason).toMatch(/removed/)
    expect((await dropped).ops[0]).toEqual({ op: 'del', coll: 'members', id: otherMemberId })

    // The same device (member token) is refused at the handshake…
    const retry = track(openSocket(url, { token: otherToken, sessionId }))
    await expect(waitConnected(retry)).rejects.toThrow('banned')

    // …and the same guest key cannot rejoin through the invite.
    const rejoin = await app.inject({
      method: 'POST',
      url: `/api/join/${inviteCode}`,
      payload: { displayName: 'Bram', guestKey: OTHER_GUEST_KEY },
    })
    expect(rejoin.statusCode).toBe(403)
    expect(rejoin.json().code).toBe('banned')

    // A fresh snapshot no longer lists them.
    const fresh = once<Snapshot>(player.socket, 'snapshot')
    player.socket.emit('session:join', { code: sessionId })
    expect((await fresh).members.map((member) => member.id)).not.toContain(otherMemberId)
  })

  it('does not let players kick or the GM kick themselves', async () => {
    const gm = await gmSocket()
    const player = await playerSocket()

    const forbidden = once<{ code: string }>(player.socket, 'error')
    player.socket.emit('member:kick', { memberId: playerMemberId })
    expect((await forbidden).code).toBe('forbidden')

    const gmSelf = gm.snapshot.selfMemberId
    const invalid = once<{ code: string }>(gm.socket, 'error')
    gm.socket.emit('member:kick', { memberId: gmSelf })
    expect((await invalid).code).toBe('invalid')
  })
})
