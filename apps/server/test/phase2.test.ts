import type { Patch, Scene, Snapshot, Token, TokenCreate, Wall } from '@vtt/shared'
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

const PASSWORD = 'realtime test password'
const GUEST_KEY = 'guest-ara-0001'

const tokenInput = (overrides: Partial<TokenCreate> = {}): TokenCreate => ({
  name: 'Token',
  kind: 'npc',
  assetId: null,
  x: 1500,
  y: 1000,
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

const tokenFrom = (patch: Patch): Token => {
  const op = patch.ops[0]
  if (!op || op.op !== 'put' || op.coll !== 'tokens') throw new Error('expected a token put')
  return op.data as Token
}

describe('Phase 2 realtime session', () => {
  let ctx: TestContext
  let app: FastifyInstance
  let url = ''
  let cookie = ''
  let campaignId = ''
  let sceneId = ''
  let sessionId = ''
  let inviteCode = ''
  let playerToken = ''
  let playerMemberId = ''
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
      payload: { name: 'Realtime Keep', description: 'Socket tests.' },
    })
    expect(campaign.statusCode).toBe(201)
    const detail = campaign.json()
    campaignId = detail.campaign.id
    sceneId = detail.scenes[0].id
    // These tests are about sync, not fog: light the scene so players see
    // every token (server-side visibility has its own tests in phase9).
    await app.inject({
      method: 'PATCH',
      url: `/api/scenes/${sceneId}`,
      headers: { cookie },
      payload: { ambientLight: 1 },
    })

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
    playerMemberId = joined.json().member.id
  })

  afterEach(async () => {
    for (const socket of sockets.splice(0)) socket.disconnect()
    // Let the server process disconnects before the next test opens a room.
    await new Promise((resolve) => setTimeout(resolve, 60))
  })

  afterAll(async () => {
    await ctx.cleanup()
  })

  it('seats the GM and sends an initial snapshot', async () => {
    const { snapshot } = await gmSocket()
    expect(snapshot.isGm).toBe(true)
    expect(snapshot.scene.id).toBe(sceneId)
    expect(snapshot.rev).toBe(0)
    // The player who joined got a token of their own; nothing else is placed.
    expect(snapshot.tokens).toHaveLength(1)
    expect(snapshot.tokens[0]).toMatchObject({ kind: 'pc', ownerMemberId: playerMemberId })

    const self = snapshot.members.find((member) => member.id === snapshot.selfMemberId)
    expect(self?.role).toBe('gm')
    expect(self?.displayName).toBe('Keeper')
  })

  it('seats a player with the member token and marks them not-GM', async () => {
    const { snapshot } = await playerSocket()
    expect(snapshot.isGm).toBe(false)
    expect(snapshot.selfMemberId).toBe(playerMemberId)
    expect(snapshot.members.some((member) => member.id === playerMemberId)).toBe(true)
  })

  it('refuses a socket with no credentials', async () => {
    const socket = track(openSocket(url, { sessionId }))
    await expect(waitConnected(socket)).rejects.toThrow(/unauthorized/)
  })

  let tokenId = ''
  let lastRev = 0

  it('broadcasts a GM-added token to players', async () => {
    const gm = await gmSocket()
    const player = await playerSocket()

    const patchPromise = once<Patch>(player.socket, 'patch')
    gm.socket.emit('token:add', {
      token: tokenInput({ name: 'Ogre', kind: 'monster', x: 1200, y: 800 }),
    })
    const patch = await patchPromise

    expect(patch.rev).toBe(gm.snapshot.rev + 1)
    const token = tokenFrom(patch)
    expect(token.name).toBe('Ogre')
    expect(token.kind).toBe('monster')
    expect(token.sceneId).toBe(sceneId)
    expect(token.x).toBe(1200)
    expect(token.y).toBe(800)

    tokenId = token.id
    lastRev = patch.rev
  })

  it('clamps token moves to the scene bounds', async () => {
    const gm = await gmSocket()
    const player = await playerSocket()

    const patchPromise = once<Patch>(player.socket, 'patch')
    gm.socket.emit('token:move', { id: tokenId, x: 999_999, y: -500 })
    const patch = await patchPromise

    const token = tokenFrom(patch)
    expect(token.x).toBe(3000)
    expect(token.y).toBe(0)
    expect(patch.rev).toBe(lastRev + 1)
    lastRev = patch.rev
  })

  it('refuses a player moving a token they do not own, without a patch', async () => {
    const player = await playerSocket()
    const errorPromise = once<{ code: string }>(player.socket, 'error')
    const silent = noEvent(player.socket, 'patch')

    player.socket.emit('token:move', { id: tokenId, x: 10, y: 10 })

    expect((await errorPromise).code).toBe('forbidden')
    await silent
  })

  it('lets a player move their own token until the GM locks it', async () => {
    const gm = await gmSocket()
    const player = await playerSocket()

    const addPromise = once<Patch>(player.socket, 'patch')
    gm.socket.emit('token:add', {
      token: tokenInput({ name: 'Ara', kind: 'pc', ownerMemberId: playerMemberId }),
    })
    const added = tokenFrom(await addPromise)

    const movePromise = once<Patch>(player.socket, 'patch')
    player.socket.emit('token:move', { id: added.id, x: 400, y: 300 })
    const moved = tokenFrom(await movePromise)
    expect(moved.x).toBe(400)
    expect(moved.y).toBe(300)

    const lockPromise = once<Patch>(player.socket, 'patch')
    gm.socket.emit('token:update', { id: added.id, patch: { locked: true } })
    expect(tokenFrom(await lockPromise).locked).toBe(true)

    const errorPromise = once<{ code: string }>(player.socket, 'error')
    player.socket.emit('token:move', { id: added.id, x: 500, y: 500 })
    expect((await errorPromise).code).toBe('forbidden')
  })

  it('does not let players add tokens or change the scene', async () => {
    const player = await playerSocket()

    const addError = once<{ code: string }>(player.socket, 'error')
    player.socket.emit('token:add', { token: tokenInput({ name: 'Cheat' }) })
    expect((await addError).code).toBe('forbidden')

    const sceneError = once<{ code: string }>(player.socket, 'error')
    player.socket.emit('scene:update', { patch: { ambientLight: 1 } })
    expect((await sceneError).code).toBe('forbidden')
  })

  it('relays ephemeral drag previews with the sender id and no rev bump', async () => {
    const gm = await gmSocket()
    const player = await playerSocket()

    const beforePromise = once<Snapshot>(player.socket, 'snapshot')
    player.socket.emit('session:join', { code: sessionId })
    const before = await beforePromise

    const previewPromise = once<{ id: string; x: number; y: number; memberId: string }>(
      gm.socket,
      'drag:preview',
    )
    player.socket.emit('drag:preview', { id: tokenId, x: 10, y: 20 })
    const preview = await previewPromise
    expect(preview).toMatchObject({ id: tokenId, x: 10, y: 20, memberId: playerMemberId })

    const afterPromise = once<Snapshot>(player.socket, 'snapshot')
    player.socket.emit('session:join', { code: sessionId })
    const after = await afterPromise
    expect(after.rev).toBe(before.rev)
  })

  it('applies GM scene updates and persists them', async () => {
    const gm = await gmSocket()
    const player = await playerSocket()

    const patchPromise = once<Patch>(player.socket, 'patch')
    gm.socket.emit('scene:update', { patch: { ambientLight: 0.35, name: 'Flooded Hall' } })
    const patch = await patchPromise

    const op = patch.ops[0]
    if (!op || op.op !== 'put' || op.coll !== 'scene') throw new Error('expected a scene put')
    const scene = op.data as Scene
    expect(scene.ambientLight).toBeCloseTo(0.35)
    expect(scene.name).toBe('Flooded Hall')
    expect(scene.updatedAt).toBeGreaterThanOrEqual(scene.createdAt)

    const reloadPromise = once<Snapshot>(player.socket, 'snapshot')
    player.socket.emit('session:join', { code: sessionId })
    const reloaded = await reloadPromise
    expect(reloaded.scene.name).toBe('Flooded Hall')
  })

  it('saves doors and only opens doors and windows', async () => {
    const gm = await gmSocket()
    const player = await playerSocket()

    const savePromise = once<Patch>(player.socket, 'patch')
    gm.socket.emit('wall:save', {
      wall: {
        points: [
          [100, 100],
          [400, 100],
        ],
        kind: 'door',
        open: false,
        blocksLight: true,
        blocksMove: true,
        secret: false,
      },
    })
    const saved = await savePromise
    const wallOp = saved.ops[0]
    if (!wallOp || wallOp.op !== 'put' || wallOp.coll !== 'walls') {
      throw new Error('expected a wall put')
    }
    const wall = wallOp.data as Wall

    const openPromise = once<Patch>(player.socket, 'patch')
    gm.socket.emit('door:toggle', { id: wall.id, open: true })
    const opened = await openPromise
    const openedOp = opened.ops[0]
    if (!openedOp || openedOp.op !== 'put' || openedOp.coll !== 'walls') {
      throw new Error('expected a wall put')
    }
    expect((openedOp.data as Wall).open).toBe(true)

    const plainPromise = once<Patch>(player.socket, 'patch')
    gm.socket.emit('wall:save', {
      wall: {
        points: [
          [0, 0],
          [0, 200],
        ],
        kind: 'wall',
        open: false,
        blocksLight: true,
        blocksMove: true,
        secret: false,
      },
    })
    const plainOp = (await plainPromise).ops[0]
    if (!plainOp || plainOp.op !== 'put' || plainOp.coll !== 'walls') {
      throw new Error('expected a wall put')
    }

    const errorPromise = once<{ code: string }>(gm.socket, 'error')
    gm.socket.emit('door:toggle', { id: (plainOp.data as Wall).id, open: true })
    expect((await errorPromise).code).toBe('invalid')
  })

  it('accepts client-chosen wall ids only in the server id format', async () => {
    const gm = await gmSocket()
    const wall = {
      points: [
        [10, 10],
        [10, 90],
      ] as [number, number][],
      kind: 'wall' as const,
      open: false,
      blocksLight: true,
      blocksMove: true,
      secret: false,
    }

    const badPromise = once<{ code: string }>(gm.socket, 'error')
    gm.socket.emit('wall:save', { wall: { ...wall, id: 'not-a-wall-id' } })
    expect((await badPromise).code).toBe('invalid')

    const id = 'wal_0123456789abcdef0123'
    const savedPromise = once<Patch>(gm.socket, 'patch')
    gm.socket.emit('wall:save', { wall: { ...wall, id } })
    const saved = await savedPromise
    expect(saved.ops[0]?.id).toBe(id)

    // Saving the same id again edits the wall in place instead of failing.
    const editPromise = once<Patch>(gm.socket, 'patch')
    gm.socket.emit('wall:save', { wall: { ...wall, id, kind: 'window' } })
    const edited = (await editPromise).ops[0]
    if (!edited || edited.op !== 'put') throw new Error('expected a wall put')
    expect((edited.data as Wall).kind).toBe('window')
    expect(edited.data as Wall).toMatchObject({
      createdAt: (saved.ops[0] as { data: Wall }).data.createdAt,
    })
  })

  it('tracks presence and host status', async () => {
    const gm = await gmSocket()
    // The GM's own join can deliver a presence event after `gmSocket` resolves;
    // wait for the one that actually includes the joining player.
    const presenceWithPlayer = new Promise<{ members: { id: string }[] }>((resolve) => {
      const listener = (payload: { members: { id: string }[] }) => {
        if (!payload.members.some((member) => member.id === playerMemberId)) return
        gm.socket.off('presence', listener)
        resolve(payload)
      }
      gm.socket.on('presence', listener)
    })
    const player = await playerSocket()
    const presence = await presenceWithPlayer
    expect(presence.members.map((member) => member.id)).toContain(playerMemberId)

    const leavePromise = once<{ members: { id: string }[] }>(gm.socket, 'presence')
    player.socket.disconnect()
    const afterLeave = await leavePromise
    expect(afterLeave.members.map((member) => member.id)).not.toContain(playerMemberId)
    expect(afterLeave.members.length).toBeGreaterThan(0)

    const secondPlayer = await playerSocket()
    // The player's own join also broadcasts `host:status { online: true }`,
    // possibly after its snapshot; wait specifically for the offline event.
    const hostOffline = new Promise<boolean>((resolve) => {
      secondPlayer.socket.on('host:status', ({ online }: { online: boolean }) => {
        if (!online) resolve(online)
      })
    })
    gm.socket.disconnect()
    expect(await hostOffline).toBe(false)
  })

  it('reloads persisted tokens at the persisted revision', async () => {
    const gm = await gmSocket()

    const patchPromise = once<Patch>(gm.socket, 'patch')
    gm.socket.emit('token:add', {
      token: tokenInput({ name: 'Persistent', kind: 'npc', x: 750, y: 650 }),
    })
    const patch = await patchPromise
    const token = tokenFrom(patch)

    gm.socket.disconnect()
    await new Promise((resolve) => setTimeout(resolve, 80))

    const reloaded = await gmSocket()
    expect(reloaded.snapshot.rev).toBe(patch.rev)
    const persisted = reloaded.snapshot.tokens.find((entry) => entry.id === token.id)
    expect(persisted?.x).toBe(750)
    expect(persisted?.y).toBe(650)
  })

  it('gives a new player a token of their own, once, live at an open table', async () => {
    const gm = await gmSocket()
    const spawned = once<Patch>(gm.socket, 'patch')
    const joined = await app.inject({
      method: 'POST',
      url: `/api/join/${inviteCode}`,
      payload: { displayName: 'Bram', guestKey: 'guest-bram-0001' },
    })
    expect(joined.statusCode).toBe(201)
    const memberId = joined.json().member.id
    const token = tokenFrom(await spawned)
    expect(token).toMatchObject({ name: 'Bram', kind: 'pc', ownerMemberId: memberId })
    // Not on top of anyone already standing in the middle.
    const others = gm.snapshot.tokens.filter((other) => other.id !== token.id)
    for (const other of others) {
      expect(Math.hypot(other.x - token.x, other.y - token.y)).toBeGreaterThan(10)
    }

    // The same browser coming back keeps its seat and gets no second token.
    const quiet = noEvent(gm.socket, 'patch', 250)
    const again = await app.inject({
      method: 'POST',
      url: `/api/join/${inviteCode}`,
      payload: { displayName: 'Bram', guestKey: 'guest-bram-0001' },
    })
    expect(again.statusCode).toBe(200)
    await quiet
  })

  it('kicks every socket when the GM ends the session', async () => {
    const player = await playerSocket()
    const kickedPromise = once<{ reason: string }>(player.socket, 'kicked')

    const ended = await app.inject({
      method: 'POST',
      url: `/api/sessions/${sessionId}/end`,
      headers: { cookie },
    })
    expect(ended.statusCode).toBe(200)

    const kicked = await kickedPromise
    expect(kicked.reason).toContain('ended')

    const blocked = track(openSocket(url, { token: playerToken, sessionId }))
    await expect(waitConnected(blocked)).rejects.toThrow(/session_ended/)
  })
})
