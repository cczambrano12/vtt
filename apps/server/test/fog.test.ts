import {
  hexCenter,
  inRings,
  type DrawMode,
  type DrawShape,
  type Fog,
  type IntentName,
  type IntentPayloadMap,
  type Patch,
  type Scene,
  type Snapshot,
  type Token,
} from '@vtt/shared'
import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import {
  createTestApp,
  listen,
  multipart,
  once,
  openSocket,
  sessionCookie,
  waitConnected,
  type ClientSocket,
  type TestContext,
} from './helpers'

const rect = (x: number, y: number, w: number, h: number): DrawShape => ({
  type: 'rect',
  x,
  y,
  w,
  h,
})

/** A client's view, built only from what the server sends it. */
class Mirror {
  readonly tokens = new Map<string, Token>()
  readonly errors: string[] = []
  scene: Scene
  fog: Fog

  constructor(
    readonly socket: ClientSocket,
    snapshot: Snapshot,
  ) {
    this.scene = snapshot.scene
    this.fog = snapshot.fog!
    for (const token of snapshot.tokens) this.tokens.set(token.id, token)
    socket.on('error', (error: { message: string }) => this.errors.push(error.message))
    socket.on('patch', (patch: Patch) => {
      for (const op of patch.ops) {
        if (op.coll === 'tokens') {
          if (op.op === 'put') this.tokens.set(op.id, op.data as Token)
          else this.tokens.delete(op.id)
        } else if (op.op === 'put' && op.coll === 'fog') this.fog = op.data as Fog
        else if (op.op === 'put' && op.coll === 'scene') this.scene = op.data as Scene
      }
    })
  }

  /** Waits until the server has handled everything sent so far. */
  async settle() {
    const done = once(this.socket, 'pong')
    this.socket.emit('ping', { at: 0 })
    await done
  }

  async send<K extends IntentName>(name: K, payload: IntentPayloadMap[K]) {
    const emit = this.socket.emit.bind(this.socket) as (name: string, payload: unknown) => void
    emit(name, payload)
    await this.settle()
  }

  async draw(mode: DrawMode, shape: DrawShape) {
    const done = once<{ changed: boolean }>(this.socket, 'map:done')
    this.socket.emit('fog:draw', { requestId: 'stroke', mode, shape })
    return (await done).changed
  }

  erased(x: number, y: number) {
    return inRings(this.fog.rings, x, y)
  }
}

describe('Darkness eraser', () => {
  let ctx: TestContext
  let app: FastifyInstance
  let url = ''
  let cookie = ''
  let campaignId = ''
  let scene: Scene
  let sessionId = ''
  let memberToken = ''
  const sockets: ClientSocket[] = []

  const post = (path: string, payload: object) =>
    app.inject({ method: 'POST', url: path, headers: { cookie }, payload })
  const patchScene = (payload: object) =>
    app.inject({ method: 'PATCH', url: `/api/scenes/${scene.id}`, headers: { cookie }, payload })
  const openTable = async (target: Scene) => {
    const created = await post(`/api/campaigns/${target.campaignId}/sessions`, {
      sceneId: target.id,
      ttlHours: 24,
      maxUses: 10,
    })
    sessionId = created.json().session.id
    const joined = await app.inject({
      method: 'POST',
      url: `/api/join/${created.json().invite.code}`,
      payload: { displayName: 'Ara', guestKey: 'guest-fog-ara' },
    })
    memberToken = joined.json().memberToken
  }
  const connect = async (auth: { cookie?: string; token?: string }) => {
    const socket = openSocket(url, { ...auth, sessionId })
    sockets.push(socket)
    const snapshot = once<Snapshot>(socket, 'snapshot')
    await waitConnected(socket)
    return new Mirror(socket, await snapshot)
  }
  const closeAll = async () => {
    for (const socket of sockets.splice(0)) socket.disconnect()
    await new Promise((resolve) => setTimeout(resolve, 60))
  }
  const addMonster = (gm: Mirror, x: number, y: number) =>
    gm.send('token:add', {
      token: {
        name: 'Ghoul',
        kind: 'monster',
        assetId: null,
        x,
        y,
        w: 90,
        h: 90,
        rotation: 0,
        z: 0,
        locked: false,
        ownerMemberId: null,
        stats: {},
        conditions: [],
        light: null,
      },
    })
  const seesGhoul = async (player: Mirror) => {
    await player.settle()
    return [...player.tokens.values()].some((token) => token.name === 'Ghoul')
  }

  beforeAll(async () => {
    ctx = await createTestApp()
    app = ctx.app
    url = await listen(app)
    const setup = await app.inject({
      method: 'POST',
      url: '/api/auth/setup',
      payload: { name: 'Keeper', password: 'darkness eraser test password' },
    })
    cookie = sessionCookie(setup)
    const campaign = await post('/api/campaigns', { name: 'Dim Deeps', description: '' })
    campaignId = campaign.json().campaign.id
  })

  // A fresh 3000×2000 image scene and table for every test.
  beforeEach(async () => {
    await closeAll()
    scene = (await post(`/api/campaigns/${campaignId}/scenes`, { name: 'Vault' })).json().scene
    await openTable(scene)
  })

  afterAll(async () => {
    await closeAll()
    await ctx.cleanup()
  })

  it('shows players what stands in the erased area, and hides it when painted back', async () => {
    const gm = await connect({ cookie })
    const ara = await connect({ token: memberToken })
    await addMonster(gm, 400, 400)
    expect(await seesGhoul(ara)).toBe(false)

    expect(await gm.draw('carve', rect(200, 200, 400, 400))).toBe(true)
    expect(await seesGhoul(ara)).toBe(true)
    expect(ara.fog.rings).toEqual(gm.fog.rings)
    // The same stroke again makes no difference.
    expect(await gm.draw('carve', rect(200, 200, 400, 400))).toBe(false)

    // A hole in the middle: dark again there, still erased around it.
    expect(await gm.draw('fill', rect(350, 350, 100, 100))).toBe(true)
    expect(await seesGhoul(ara)).toBe(false)
    expect(gm.erased(400, 400)).toBe(false)
    expect(gm.erased(250, 250)).toBe(true)
  })

  it('is stored with the scene', async () => {
    let gm = await connect({ cookie })
    await gm.draw('carve', {
      type: 'brush',
      points: [
        [500, 500],
        [900, 500],
      ],
      radius: 100,
    })
    const { rings } = gm.fog
    expect(rings).not.toEqual([])

    // The room is dropped with its last socket and loads from the database.
    await closeAll()
    gm = await connect({ cookie })
    expect(gm.fog.rings).toEqual(rings)
    // And it belongs to the scene, not to the table.
    await closeAll()
    await openTable(scene)
    gm = await connect({ cookie })
    expect(gm.fog.rings).toEqual(rings)
    expect(gm.fog).toMatchObject({ canUndo: false, canRedo: false })
  })

  it('undoes, redoes and clears', async () => {
    const gm = await connect({ cookie })
    await gm.draw('carve', rect(0, 0, 500, 500))
    await gm.draw('carve', rect(1000, 1000, 500, 500))
    await gm.send('fog:undo', {})
    expect([gm.erased(250, 250), gm.erased(1250, 1250)]).toEqual([true, false])
    expect(gm.fog).toMatchObject({ canUndo: true, canRedo: true })
    await gm.send('fog:redo', {})
    expect(gm.erased(1250, 1250)).toBe(true)
    await gm.send('fog:clear', {})
    expect(gm.fog.rings).toEqual([])
    await gm.send('fog:undo', {})
    expect(gm.erased(250, 250)).toBe(true)
  })

  it('is only for the GM', async () => {
    const gm = await connect({ cookie })
    const ara = await connect({ token: memberToken })
    await ara.send('fog:draw', { requestId: 'x', mode: 'carve', shape: rect(0, 0, 500, 500) })
    await ara.send('fog:clear', {})
    await ara.send('fog:undo', {})
    await ara.send('fog:redo', {})
    expect(ara.errors).toEqual(Array(4).fill('Only the GM can do that.'))
    expect(gm.fog.rings).toEqual([])
  })

  it('paints darkness over revealed hexes, exactly where the stroke went', async () => {
    const gm = await connect({ cookie })
    await gm.send('scene:update', { patch: { gridType: 'hex' } })
    const grid = { type: 'hex' as const, size: scene.gridSize, offsetX: 0, offsetY: 0 }
    const near = hexCenter(5, 5, grid)
    await gm.send('fog:hex', { col: 5, row: 5, revealed: true })
    await gm.send('fog:hex', { col: 8, row: 8, revealed: true })

    // The right half of one hex.
    await gm.draw('fill', rect(near.x, near.y - 200, 200, 400))
    expect(gm.scene.revealedHexes).toEqual([[8, 8]])
    expect(gm.erased(near.x - 20, near.y)).toBe(true)
    expect(gm.erased(near.x + 20, near.y)).toBe(false)

    // Hiding the hex takes the rest of it, and undo brings both steps back.
    await gm.send('fog:hex', { col: 5, row: 5, revealed: false })
    expect(gm.erased(near.x - 20, near.y)).toBe(false)
    await gm.send('fog:undo', {})
    await gm.send('fog:undo', {})
    expect(gm.fog.rings).toEqual([])
    expect(gm.scene.revealedHexes).toEqual([
      [5, 5],
      [8, 8],
    ])
  })

  it('stretches with a map image, live and stored, and survives grid changes', async () => {
    const gm = await connect({ cookie })
    await gm.draw('carve', rect(600, 600, 300, 300))
    await patchScene({ gridSize: 70 })
    await gm.settle()
    expect(gm.erased(700, 700)).toBe(true)
    await patchScene({ width: 6000, height: 4000 })
    await gm.settle()
    expect([gm.erased(700, 700), gm.erased(1500, 1500)]).toEqual([false, true])
    // Earlier states belong to the old size.
    expect(gm.fog.canUndo).toBe(false)

    await closeAll()
    await patchScene({ width: 3000, height: 2000 })
    const again = await connect({ cookie })
    expect([again.erased(700, 700), again.erased(1500, 1500)]).toEqual([true, false])
  })

  it('is cropped with a drawn canvas', async () => {
    scene = (
      await post(`/api/campaigns/${campaignId}/scenes`, {
        name: 'Cellar',
        mapKind: 'drawn',
        cols: 20,
        rows: 10,
      })
    ).json().scene
    await openTable(scene)
    const gm = await connect({ cookie })
    await gm.draw('carve', rect(500, 0, 1500, 500))
    await patchScene({ width: 1000 })
    await gm.settle()
    expect(gm.erased(700, 250)).toBe(true)
    expect(Math.max(...gm.fog.rings.flat().map(([x]) => x))).toBe(1000)
  })

  it('travels with a campaign export', async () => {
    const gm = await connect({ cookie })
    await gm.draw('carve', rect(100, 100, 300, 300))
    const { rings } = gm.fog
    const exported = await app.inject({
      method: 'GET',
      url: `/api/campaigns/${campaignId}/export`,
      headers: { cookie },
    })
    const form = multipart('c.zip', 'application/zip', exported.rawPayload)
    const imported = await app.inject({
      method: 'POST',
      url: '/api/campaigns/import',
      headers: { cookie, 'content-type': form.contentType },
      payload: form.body,
    })
    expect(imported.statusCode).toBe(201)
    const detail = await app.inject({
      method: 'GET',
      url: `/api/campaigns/${imported.json().campaign.id}`,
      headers: { cookie },
    })
    const scenes: Scene[] = detail.json().scenes
    const found = []
    for (const copy of scenes) {
      await closeAll()
      await openTable(copy)
      found.push((await connect({ cookie })).fog.rings)
    }
    expect(found).toContainEqual(rings)
  })
})
