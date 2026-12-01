import type { Patch, Scene, Snapshot, Token } from '@vtt/shared'
import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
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

describe('Switching scenes in a session', () => {
  let ctx: TestContext
  let app: FastifyInstance
  let url = ''
  let cookie = ''
  let campaignId = ''
  let first: Scene
  let second: Scene
  let sessionId = ''
  let code = ''
  let ara: { memberToken: string; member: { id: string } }
  const sockets: ClientSocket[] = []

  const post = (path: string, payload: object, as = cookie) =>
    app.inject({ method: 'POST', url: path, headers: { cookie: as }, payload })
  const newScene = async (campaign: string, input: object): Promise<Scene> =>
    (await post(`/api/campaigns/${campaign}/scenes`, input)).json().scene
  const join = async (displayName: string, guestKey: string) =>
    (
      await app.inject({
        method: 'POST',
        url: `/api/join/${code}`,
        payload: { displayName, guestKey },
      })
    ).json()
  const show = (scene: Scene) => post(`/api/sessions/${sessionId}/scene`, { sceneId: scene.id })

  /** The latest snapshot, with the revision patches have brought it to. */
  const connect = async (auth: { cookie?: string; token?: string }) => {
    const socket = openSocket(url, { ...auth, sessionId })
    sockets.push(socket)
    const arrived = once<Snapshot>(socket, 'snapshot')
    await waitConnected(socket)
    const view = { socket, snapshot: await arrived }
    socket.on('snapshot', (snapshot: Snapshot) => (view.snapshot = snapshot))
    socket.on('patch', (patch: Patch) => {
      expect(patch.rev).toBe(view.snapshot.rev + 1)
      view.snapshot.rev = patch.rev
      for (const op of patch.ops) {
        if (op.op === 'put' && op.coll === 'session') view.snapshot.state = op.data as never
        if (op.coll !== 'tokens') continue
        const rest = view.snapshot.tokens.filter((token) => token.id !== op.id)
        view.snapshot.tokens = op.op === 'put' ? [...rest, op.data as Token] : rest
      }
    })
    return view
  }
  type View = Awaited<ReturnType<typeof connect>>
  const send = async (view: View, name: string, payload: unknown) => {
    ;(view.socket.emit as (name: string, payload: unknown) => void).call(view.socket, name, payload)
    const done = once(view.socket, 'pong')
    view.socket.emit('ping', { at: 0 })
    await done
  }
  const settle = (view: View) => send(view, 'ping', { at: 0 })
  const ownToken = (view: View) =>
    view.snapshot.tokens.find((token) => token.ownerMemberId === ara.member.id)
  const closeAll = async () => {
    for (const socket of sockets.splice(0)) socket.disconnect()
    await new Promise((resolve) => setTimeout(resolve, 60))
  }

  beforeAll(async () => {
    ctx = await createTestApp()
    app = ctx.app
    url = await listen(app)
    cookie = sessionCookie(
      await app.inject({
        method: 'POST',
        url: '/api/auth/setup',
        payload: { name: 'Keeper', password: 'scene switch test password' },
      }),
    )
    campaignId = (await post('/api/campaigns', { name: 'Two Maps', description: '' })).json()
      .campaign.id
  })

  beforeEach(async () => {
    await closeAll()
    first = await newScene(campaignId, { name: 'Village' })
    second = await newScene(campaignId, { name: 'Cellar', mapKind: 'drawn', cols: 20, rows: 10 })
    const created = (
      await post(`/api/campaigns/${campaignId}/sessions`, {
        sceneId: first.id,
        ttlHours: 24,
        maxUses: 10,
      })
    ).json()
    sessionId = created.session.id
    code = created.invite.code
    ara = await join('Ara', 'guest-switch-ara')
  })

  afterAll(async () => {
    await closeAll()
    await ctx.cleanup()
  })

  it('takes everyone along at once, on the same sockets and seats', async () => {
    const gm = await connect({ cookie })
    const player = await connect({ token: ara.memberToken })
    await send(gm, 'chat:send', { body: 'Down we go', whisper: false })
    const response = await show(second)
    expect(response.json().session.sceneId).toBe(second.id)
    await settle(gm)
    await settle(player)
    for (const view of [gm, player]) {
      expect(view.snapshot.scene.id).toBe(second.id)
      expect(view.snapshot.drawing).toMatchObject({ sceneId: second.id, rings: [] })
      expect(view.snapshot.recentChat.map((line) => line.body)).toEqual(['Down we go'])
      expect(view.snapshot.members).toHaveLength(2)
    }
    expect([gm.snapshot.isGm, player.snapshot.isGm]).toEqual([true, false])

    // Edits now land on the new scene, at consecutive revisions for everyone.
    await send(gm, 'map:draw', {
      requestId: 'r',
      mode: 'carve',
      shape: { type: 'rect', x: 0, y: 0, w: 500, h: 500 },
    })
    await settle(player)
    expect(player.snapshot.rev).toBe(gm.snapshot.rev)
    await show(first)
    await settle(gm)
    expect(gm.snapshot).toMatchObject({ drawing: null, walls: [], scene: { id: first.id } })
    await show(second)
    await settle(gm)
    expect(gm.snapshot.drawing?.rings).toHaveLength(1)
  })

  it('keeps separate tokens, HP and conditions per scene', async () => {
    const gm = await connect({ cookie })
    const player = await connect({ token: ara.memberToken })
    const here = ownToken(player)!
    await send(player, 'token:update', {
      id: here.id,
      patch: { stats: { hp: 3, maxHp: 9 }, conditions: ['poisoned'] },
    })
    await show(second)
    await settle(player)
    const there = ownToken(player)!
    expect(there.id).not.toBe(here.id)
    expect(there).toMatchObject({ name: 'Ara', stats: {}, conditions: [], sceneId: second.id })
    await send(player, 'token:update', { id: there.id, patch: { stats: { hp: 7, maxHp: 9 } } })

    await show(first)
    await settle(player)
    expect(ownToken(player)).toMatchObject({
      id: here.id,
      stats: { hp: 3, maxHp: 9 },
      conditions: ['poisoned'],
    })
    await show(second)
    await settle(player)
    expect(ownToken(player)).toMatchObject({ id: there.id, stats: { hp: 7, maxHp: 9 } })

    // A token the GM deleted is not made again on the next visit.
    await send(gm, 'token:remove', { id: there.id })
    await show(first)
    await show(second)
    await settle(player)
    expect(ownToken(player)).toBeUndefined()
  })

  it('seats a player who joins later in whichever scene is showing', async () => {
    const gm = await connect({ cookie })
    await show(second)
    const bel = await join('Bel', 'guest-switch-bel')
    await settle(gm)
    const bels = () => gm.snapshot.tokens.filter((t) => t.ownerMemberId === bel.member.id)
    expect(bels()).toHaveLength(1)
    await show(first)
    await settle(gm)
    expect(bels()).toHaveLength(1)
    expect(bels()[0]!.sceneId).toBe(first.id)
  })

  it('leaves combat with its scene and carries the handout along', async () => {
    const gm = await connect({ cookie })
    await send(gm, 'combat:start', { tokenIds: [ownToken(gm)!.id] })
    const { combat } = gm.snapshot.state
    expect(combat?.entries).toHaveLength(1)
    await show(second)
    await settle(gm)
    expect(gm.snapshot.state.combat).toBeNull()
    await show(first)
    await settle(gm)
    expect(gm.snapshot.state.combat).toEqual(combat)
  })

  it('works with nobody at the table, and survives the room closing', async () => {
    expect((await show(second)).statusCode).toBe(200)
    const player = await connect({ token: ara.memberToken })
    expect(player.snapshot.scene.id).toBe(second.id)
    expect(ownToken(player)).toBeDefined()
    await closeAll()
    const gm = await connect({ cookie })
    expect(gm.snapshot.scene.id).toBe(second.id)
    // Showing the scene that is already up changes nothing.
    const { rev } = gm.snapshot
    await show(second)
    await settle(gm)
    expect(gm.snapshot.rev).toBe(rev)
  })

  it('refuses players, other campaigns and ended sessions', async () => {
    expect(
      (await post(`/api/sessions/${sessionId}/scene`, { sceneId: second.id }, '')).statusCode,
    ).toBe(401)
    const other = (await post('/api/campaigns', { name: 'Other', description: '' })).json().campaign
    const foreign = await newScene(other.id, { name: 'Elsewhere' })
    expect((await show(foreign)).json().message).toBe(
      'That scene does not belong to this campaign.',
    )
    await post(`/api/sessions/${sessionId}/end`, {})
    expect((await show(second)).statusCode).toBe(409)
  })
})
