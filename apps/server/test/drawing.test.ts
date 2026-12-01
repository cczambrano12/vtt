import {
  newId,
  type Drawing,
  type DrawMode,
  type DrawShape,
  type IntentName,
  type IntentPayloadMap,
  type Patch,
  type Scene,
  type SceneInput,
  type Snapshot,
  type Token,
  type Wall,
  type WallCreate,
} from '@vtt/shared'
import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { readZip, writeZip } from '../src/lib/zip'
import type { Pair } from '../src/mapping/boolean'
import { contourLines } from '../src/mapping/contour'
import { segmentKey } from '../src/mapping/diff'
import type { Floor } from '../src/mapping/floor'
import { openingsOf } from '../src/mapping/openings'
import {
  createTestApp,
  listen,
  multipart,
  once,
  openSocket,
  samplePng,
  sessionCookie,
  waitConnected,
  type ClientSocket,
  type TestContext,
} from './helpers'

const PASSWORD = 'map drawing test password'

const rect = (x: number, y: number, w: number, h: number): DrawShape => ({
  type: 'rect',
  x,
  y,
  w,
  h,
})
const circle = (x: number, y: number, radius: number): DrawShape => ({
  type: 'brush',
  points: [[x, y]],
  radius,
})
const door = (a: Pair, b: Pair, id?: string): WallCreate => ({
  ...(id ? { id } : {}),
  points: [a, b],
  kind: 'door',
  open: false,
  blocksLight: true,
  blocksMove: true,
  secret: false,
})
const keysOf = (lines: Iterable<readonly Pair[]>) => {
  const keys: string[] = []
  for (const line of lines) {
    for (let i = 1; i < line.length; i++) keys.push(segmentKey(line[i - 1]!, line[i]!))
  }
  return keys.sort()
}

/** A client's mirror of the table, built only from what the server sends it. */
class Mirror {
  readonly walls = new Map<string, Wall>()
  readonly tokens = new Map<string, Token>()
  readonly patches: Patch[] = []
  readonly errors: string[] = []
  scene: Scene
  drawing: Drawing | null
  rev: number

  constructor(
    readonly socket: ClientSocket,
    readonly snapshot: Snapshot,
  ) {
    this.scene = snapshot.scene
    this.drawing = snapshot.drawing
    this.rev = snapshot.rev
    for (const wall of snapshot.walls) this.walls.set(wall.id, wall)
    for (const token of snapshot.tokens) this.tokens.set(token.id, token)
    socket.on('patch', (patch: Patch) => this.apply(patch))
    socket.on('error', (error: { message: string }) => this.errors.push(error.message))
  }

  private apply(patch: Patch) {
    expect(patch.rev).toBe(this.rev + 1)
    this.rev = patch.rev
    this.patches.push(patch)
    for (const op of patch.ops) {
      if (op.coll === 'walls') {
        if (op.op === 'put') this.walls.set(op.id, op.data as Wall)
        else this.walls.delete(op.id)
      } else if (op.coll === 'tokens') {
        if (op.op === 'put') this.tokens.set(op.id, op.data as Token)
        else this.tokens.delete(op.id)
      } else if (op.op === 'put' && op.coll === 'drawing') this.drawing = op.data as Drawing
      else if (op.op === 'put' && op.coll === 'scene') this.scene = op.data as Scene
    }
  }

  /** Waits until the server has handled everything sent so far. */
  async settle() {
    const done = once(this.socket, 'pong')
    this.socket.emit('ping', { at: 0 })
    await done
  }

  async send<K extends IntentName>(name: K, payload: IntentPayloadMap[K]) {
    const before = this.errors.length
    const emit = this.socket.emit.bind(this.socket) as (name: string, payload: unknown) => void
    emit(name, payload)
    await this.settle()
    return this.errors.slice(before)
  }

  async draw(mode: DrawMode, shape: DrawShape) {
    const done = once<{ requestId: string; changed: boolean }>(this.socket, 'map:done')
    this.socket.emit('map:draw', { requestId: 'stroke', mode, shape })
    return (await done).changed
  }

  derived() {
    return [...this.walls.values()].filter((wall) => wall.source === 'drawing')
  }

  /** The derived walls are exactly the contour of the floor, minus the openings. */
  expectConsistent() {
    const manual = [...this.walls.values()].filter((wall) => wall.source !== 'drawing')
    const lines = contourLines(
      this.drawing!.rings as Floor,
      openingsOf(manual),
      this.scene.gridSize,
    )
    expect(keysOf(this.derived().map((wall) => wall.points))).toEqual(keysOf(lines))
  }
}

describe('Map drawing: data and protocol', () => {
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
  const patchScene = (id: string, payload: object) =>
    app.inject({ method: 'PATCH', url: `/api/scenes/${id}`, headers: { cookie }, payload })

  const newScene = async (input: Partial<SceneInput> = {}): Promise<Scene> => {
    const response = await post(`/api/campaigns/${campaignId}/scenes`, {
      name: 'Cellar',
      mapKind: 'drawn',
      cols: 20,
      rows: 10,
      ...input,
    })
    expect(response.statusCode).toBe(201)
    return response.json().scene
  }
  const openTable = async (target: Scene) => {
    const created = await post(`/api/campaigns/${campaignId}/sessions`, {
      sceneId: target.id,
      ttlHours: 24,
      maxUses: 10,
    })
    sessionId = created.json().session.id
    const joined = await app.inject({
      method: 'POST',
      url: `/api/join/${created.json().invite.code}`,
      payload: { displayName: 'Ara', guestKey: 'guest-drawing-ara' },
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
    const campaign = await post('/api/campaigns', { name: 'Drawn Deeps', description: '' })
    campaignId = campaign.json().campaign.id
  })

  // A fresh drawn scene and table for every test.
  beforeEach(async () => {
    await closeAll()
    scene = await newScene()
    await openTable(scene)
  })

  afterAll(async () => {
    await closeAll()
    await ctx.cleanup()
  })

  describe('scenes', () => {
    it('sizes a drawn scene in cells, always on a square grid', () => {
      expect(scene).toMatchObject({
        mapKind: 'drawn',
        gridType: 'square',
        gridSize: 100,
        width: 2000,
        height: 1000,
        mapAssetId: null,
      })
    })

    it('still makes image scenes by default', async () => {
      const plain = (await post(`/api/campaigns/${campaignId}/scenes`, { name: 'Plain' })).json()
      expect(plain.scene).toMatchObject({ mapKind: 'image', width: 3000, height: 2000 })
    })

    it('starts empty: a floor with nothing carved and no walls', async () => {
      const gm = await connect({ cookie })
      expect(gm.snapshot.drawing).toMatchObject({ rings: [], canUndo: false, canRedo: false })
      expect(gm.snapshot.walls).toEqual([])
    })

    it('refuses hex and gridless grids and map images', async () => {
      for (const gridType of ['hex', 'none']) {
        const refused = await patchScene(scene.id, { gridType })
        expect(refused.statusCode).toBe(400)
        expect(refused.json().message).toBe('Drawn maps use a square grid.')
      }
      const form = multipart('map.png', 'image/png', await samplePng())
      const { asset } = (
        await app.inject({
          method: 'POST',
          url: `/api/campaigns/${campaignId}/assets?kind=map`,
          headers: { cookie, 'content-type': form.contentType },
          payload: form.body,
        })
      ).json()
      const refused = await patchScene(scene.id, { mapAssetId: asset.id })
      expect(refused.json().message).toBe('A drawn map cannot have a map image.')

      const gm = await connect({ cookie })
      expect(await gm.send('scene:update', { patch: { gridType: 'hex' } })).toEqual([
        'Drawn maps use a square grid.',
      ])
      expect(await gm.send('scene:update', { patch: { mapAssetId: asset.id } })).toEqual([
        'A drawn map cannot have a map image.',
      ])
      expect(gm.patches).toEqual([])
    })

    it('turns an empty square scene into a drawn one, live, but no other', async () => {
      const plain = (await post(`/api/campaigns/${campaignId}/scenes`, { name: 'Plain' })).json()
        .scene as Scene
      await openTable(plain)
      const gm = await connect({ cookie })
      expect(gm.drawing).toBeNull()
      expect(
        await gm.send('map:draw', { requestId: 'x', mode: 'carve', shape: rect(0, 0, 100, 100) }),
      ).toEqual(['This scene is not a drawn map.'])

      expect((await patchScene(plain.id, { mapKind: 'drawn' })).statusCode).toBe(200)
      await gm.settle()
      expect(gm.scene.mapKind).toBe('drawn')
      expect(await gm.draw('carve', rect(0, 0, 100, 100))).toBe(true)
      expect(gm.drawing!.rings).toHaveLength(1)

      const hex = (await post(`/api/campaigns/${campaignId}/scenes`, { name: 'Hex' })).json().scene
      await patchScene(hex.id, { gridType: 'hex' })
      expect((await patchScene(hex.id, { mapKind: 'drawn' })).statusCode).toBe(400)
      expect((await patchScene(plain.id, { mapKind: 'image' })).statusCode).toBe(400)
    })
  })

  describe('strokes', () => {
    it('sends floor and walls to everyone in one revision', async () => {
      const gm = await connect({ cookie })
      const player = await connect({ token: memberToken })
      expect(await gm.draw('carve', rect(100, 100, 300, 300))).toBe(true)
      expect(await gm.draw('carve', circle(400, 250, 120))).toBe(true)
      expect(await gm.draw('fill', rect(200, 200, 100, 100))).toBe(true)
      await player.settle()

      expect(gm.patches).toHaveLength(3)
      for (const mirror of [gm, player]) {
        expect(mirror.drawing!.rings).toHaveLength(2)
        mirror.expectConsistent()
      }
      expect(player.drawing!.rings).toEqual(gm.drawing!.rings)
      expect([...player.walls.keys()].sort()).toEqual([...gm.walls.keys()].sort())
      for (const wall of gm.derived()) {
        expect(wall).toMatchObject({ kind: 'wall', blocksLight: true, blocksMove: true })
      }
    })

    it('acknowledges a stroke that changes nothing, without a revision', async () => {
      const gm = await connect({ cookie })
      await gm.draw('carve', rect(0, 0, 500, 500))
      const rev = gm.rev
      expect(await gm.draw('carve', rect(100, 100, 100, 100))).toBe(false)
      expect(await gm.draw('fill', rect(800, 800, 100, 100))).toBe(false)
      expect(gm.rev).toBe(rev)
    })

    it('is the GM’s alone', async () => {
      const gm = await connect({ cookie })
      await gm.draw('carve', rect(0, 0, 200, 200))
      const player = await connect({ token: memberToken })
      const only = ['Only the GM can do that.']
      expect(
        await player.send('map:draw', {
          requestId: 'x',
          mode: 'fill',
          shape: rect(0, 0, 200, 200),
        }),
      ).toEqual(only)
      expect(await player.send('map:undo', {})).toEqual(only)
      expect(await player.send('map:redo', {})).toEqual(only)
      expect(await player.send('map:clear', {})).toEqual(only)
      expect(player.patches).toEqual([])
    })

    it('refuses malformed strokes', async () => {
      const gm = await connect({ cookie })
      for (const shape of [
        { type: 'rect', x: 0, y: 0, w: -5, h: 5 },
        { type: 'brush', points: [], radius: 50 },
        { type: 'brush', points: Array.from({ length: 501 }, () => [0, 0]), radius: 50 },
        { type: 'star', x: 0, y: 0 },
      ]) {
        const errors = await gm.send('map:draw', {
          requestId: 'x',
          mode: 'carve',
          shape: shape as unknown as DrawShape,
        })
        expect(errors).toHaveLength(1)
      }
      expect(gm.patches).toEqual([])
    })

    it('blocks a player at a freshly drawn wall, and lets them by once it is carved', async () => {
      const gm = await connect({ cookie })
      await gm.draw('carve', rect(0, 0, 300, 300))
      const mine = [...gm.tokens.values()].find((token) => token.ownerMemberId)!
      await gm.send('token:move', { id: mine.id, x: 150, y: 150 })
      const player = await connect({ token: memberToken })
      expect(await player.send('token:move', { id: mine.id, x: 450, y: 150 })).toEqual([
        'A wall is in the way.',
      ])
      await gm.draw('carve', rect(300, 100, 300, 100))
      expect(await player.send('token:move', { id: mine.id, x: 450, y: 150 })).toEqual([])
      await gm.settle()
      expect(gm.tokens.get(mine.id)).toMatchObject({ x: 450, y: 150 })
    })

    it('keeps everything after the table closes and reopens', async () => {
      const gm = await connect({ cookie })
      await gm.draw('carve', rect(100, 100, 300, 300))
      await gm.draw('carve', circle(700, 500, 173.3))
      const before = { rings: gm.drawing!.rings, walls: [...gm.walls.values()] }
      // The room is dropped with its last socket, so this reloads from SQLite.
      await closeAll()
      const again = await connect({ cookie })
      expect(again.drawing!.rings).toEqual(before.rings)
      expect(again.drawing).toMatchObject({ canUndo: false, canRedo: false })
      expect([...again.walls.values()]).toEqual(expect.arrayContaining(before.walls))
      expect(again.walls.size).toBe(before.walls.length)
      again.expectConsistent()
    })
  })

  describe('joining', () => {
    const join = async (name: string) => {
      const live = (
        await app.inject({
          method: 'GET',
          url: `/api/campaigns/${campaignId}`,
          headers: { cookie },
        })
      ).json().liveSession
      const response = await app.inject({
        method: 'POST',
        url: `/api/join/${live.invites[0].code}`,
        payload: { displayName: name, guestKey: `guest-drawing-${name}` },
      })
      return response.json().member.id as string
    }
    const tokenOf = (mirror: Mirror, memberId: string) =>
      [...mirror.tokens.values()].find((token) => token.ownerMemberId === memberId)!

    it('seats new players on floor, however far from the centre, each on their own cell', async () => {
      const gm = await connect({ cookie })
      // Far corner, a long way outside the search around the centre.
      await gm.draw('carve', rect(0, 0, 200, 100))
      const spots: string[] = []
      for (const name of ['bo', 'cy']) {
        const id = await join(name)
        await gm.settle()
        const { x, y } = tokenOf(gm, id)
        spots.push(`${x},${y}`)
      }
      expect(spots.sort()).toEqual(['150,50', '50,50'])
    })

    it('does not seat them on a column', async () => {
      const gm = await connect({ cookie })
      await gm.draw('carve', rect(500, 200, 1000, 600))
      const taken = [...gm.tokens.values()].map((token) => [token.x, token.y])
      await gm.draw('fill', rect(800, 400, 400, 200))
      const id = await join('di')
      await gm.settle()
      const { x, y } = tokenOf(gm, id)
      const inColumn = x > 800 && x < 1200 && y > 400 && y < 600
      expect(inColumn).toBe(false)
      expect(x > 500 && x < 1500 && y > 200 && y < 800).toBe(true)
      expect(taken).not.toContainEqual([x, y])
    })

    it('still seats them when there is no floor, or none a cell fits', async () => {
      const gm = await connect({ cookie })
      const first = await join('ed')
      await gm.settle()
      expect(tokenOf(gm, first)).toBeDefined()
      await gm.draw('carve', circle(200, 200, 30))
      const second = await join('flo')
      await gm.settle()
      expect(tokenOf(gm, second)).toBeDefined()
    })
  })

  describe('thumbnail', () => {
    const thumb = (id: string, headers = { cookie }) =>
      app.inject({ method: 'GET', url: `/api/scenes/${id}/thumb.svg`, headers })

    it('pictures the floor of a drawn scene, for the GM only', async () => {
      const gm = await connect({ cookie })
      await gm.draw('carve', rect(100, 100, 300, 200))
      const response = await thumb(scene.id)
      expect(response.statusCode).toBe(200)
      expect(response.headers['content-type']).toContain('image/svg+xml')
      expect(response.body).toContain('viewBox="0 0 2000 1000"')
      expect(response.body).toContain('M100 100L400 100L400 300L100 300Z')
      expect((await thumb(scene.id, { cookie: '' })).statusCode).toBe(401)
    })

    it('has a picture before anything is drawn, and none for image scenes', async () => {
      expect((await thumb(scene.id)).body).toContain('<path d=""')
      const plain = (await post(`/api/campaigns/${campaignId}/scenes`, { name: 'Plain' })).json()
      expect((await thumb(plain.scene.id)).statusCode).toBe(404)
    })

    it('marks the scene as changed, so the page asks for a new picture', async () => {
      const gm = await connect({ cookie })
      const version = async () =>
        (
          await app.inject({
            method: 'GET',
            url: `/api/campaigns/${campaignId}`,
            headers: { cookie },
          })
        )
          .json()
          .scenes.find((s: Scene) => s.id === scene.id).updatedAt as number
      const before = await version()
      await new Promise((resolve) => setTimeout(resolve, 5))
      await gm.draw('carve', rect(100, 100, 300, 200))
      expect(await version()).toBeGreaterThan(before)
    })
  })

  describe('history', () => {
    it('undoes, redoes and clears', async () => {
      const gm = await connect({ cookie })
      await gm.draw('carve', rect(0, 0, 300, 300))
      const one = gm.drawing!.rings
      await gm.draw('carve', rect(200, 200, 300, 300))
      const two = gm.drawing!.rings
      expect(gm.drawing).toMatchObject({ canUndo: true, canRedo: false })

      await gm.send('map:undo', {})
      expect(gm.drawing!.rings).toEqual(one)
      expect(gm.drawing).toMatchObject({ canUndo: true, canRedo: true })
      gm.expectConsistent()
      await gm.send('map:undo', {})
      expect(gm.drawing).toMatchObject({ rings: [], canUndo: false, canRedo: true })
      expect(gm.walls.size).toBe(0)

      const rev = gm.rev
      await gm.send('map:undo', {})
      expect(gm.rev).toBe(rev)

      await gm.send('map:redo', {})
      await gm.send('map:redo', {})
      expect(gm.drawing!.rings).toEqual(two)
      expect(gm.drawing).toMatchObject({ canRedo: false })
      gm.expectConsistent()

      await gm.send('map:clear', {})
      expect(gm.drawing).toMatchObject({ rings: [], canUndo: true })
      expect(gm.walls.size).toBe(0)
      await gm.send('map:undo', {})
      expect(gm.drawing!.rings).toEqual(two)
      gm.expectConsistent()
    })

    it('can clear and restore the most intricate map it lets the GM draw', async () => {
      const vast = await newScene({ cols: 200, rows: 100 })
      await openTable(vast)
      const gm = await connect({ cookie })
      let seed = 11
      const random = () => {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
        return seed / 2 ** 32
      }
      // Criss-crossing passages leave hundreds of small rocks, each with walls.
      for (const left of [0, 6000]) {
        const points = Array.from({ length: 200 }, (): Pair => [
          left + random() * 5000,
          random() * 5000,
        ])
        expect(await gm.draw('carve', { type: 'brush', points, radius: 30 })).toBe(true)
      }
      const rings = gm.drawing!.rings
      expect(gm.walls.size).toBeGreaterThan(1000)
      gm.expectConsistent()
      expect(await gm.send('map:clear', {})).toEqual([])
      expect(gm.walls.size).toBe(0)
      expect(await gm.send('map:undo', {})).toEqual([])
      expect(gm.drawing!.rings).toEqual(rings)
      gm.expectConsistent()
    }, 20_000)

    it('forgets what was undone once something new is drawn', async () => {
      const gm = await connect({ cookie })
      await gm.draw('carve', rect(0, 0, 300, 300))
      await gm.send('map:undo', {})
      await gm.draw('carve', rect(500, 500, 100, 100))
      expect(gm.drawing).toMatchObject({ canUndo: true, canRedo: false })
    })

    it('remembers a bounded number of steps', async () => {
      const gm = await connect({ cookie })
      for (let i = 0; i < 60; i++) {
        await gm.draw(i % 2 ? 'fill' : 'carve', rect(0, 0, 100, 100))
      }
      const rev = gm.rev
      for (let i = 0; i < 55; i++) gm.socket.emit('map:undo', {})
      await gm.settle()
      expect(gm.errors).toEqual([])
      expect(gm.rev - rev).toBe(50)
      expect(gm.drawing!.canUndo).toBe(false)
    })
  })

  describe('walls', () => {
    // Ids are unique across scenes, and every test has its own scene.
    let doorId = ''
    beforeEach(() => {
      doorId = newId('wal')
    })

    it('never lets a client change a derived wall', async () => {
      const gm = await connect({ cookie })
      await gm.draw('carve', rect(0, 0, 300, 300))
      const [wall] = gm.derived()
      const refused = ['That wall belongs to the drawing.']
      const edit: WallCreate = { ...door([0, 0], [100, 0], wall!.id), kind: 'wall' }
      expect(await gm.send('wall:save', { wall: edit })).toEqual(refused)
      expect(await gm.send('walls:batch', { put: [edit], del: [] })).toEqual(refused)
      expect(await gm.send('walls:batch', { put: [], del: [wall!.id] })).toEqual(refused)
      expect(await gm.send('wall:remove', { id: wall!.id })).toEqual(refused)
      expect(gm.patches).toHaveLength(1)
    })

    it('never lets a client create one', async () => {
      const gm = await connect({ cookie })
      await gm.send('wall:save', {
        wall: { ...door([0, 0], [100, 0], doorId), source: 'drawing' } as WallCreate,
      })
      expect(gm.walls.get(doorId)!.source).toBe('manual')
    })

    it('opens the contour for a door in the same revision, and closes it after', async () => {
      const gm = await connect({ cookie })
      await gm.draw('carve', rect(100, 100, 300, 300))
      const whole = keysOf(gm.derived().map((wall) => wall.points))
      const rev = gm.rev

      await gm.send('wall:save', { wall: door([200, 100], [300, 100], doorId) })
      expect(gm.rev).toBe(rev + 1)
      expect(keysOf(gm.derived().map((wall) => wall.points))).not.toContain('100,100|400,100')
      gm.expectConsistent()

      // Moving it moves the gap.
      await gm.send('walls:batch', { put: [door([100, 200], [100, 300], doorId)], del: [] })
      gm.expectConsistent()
      // Turning it into a plain wall, or deleting it, closes the gap.
      const plain: WallCreate = { ...door([100, 200], [100, 300], doorId), kind: 'wall' }
      await gm.send('wall:save', { wall: plain })
      expect(keysOf(gm.derived().map((wall) => wall.points))).toEqual(whole)
      await gm.send('wall:save', { wall: door([100, 200], [100, 300], doorId) })
      await gm.send('wall:remove', { id: doorId })
      expect(keysOf(gm.derived().map((wall) => wall.points))).toEqual(whole)
      expect(gm.rev).toBe(rev + 5)
    })

    it('keeps doors cut through strokes and undo', async () => {
      const gm = await connect({ cookie })
      await gm.draw('carve', rect(100, 100, 300, 300))
      await gm.send('wall:save', { wall: door([200, 100], [300, 100], doorId) })
      await gm.draw('carve', rect(400, 200, 400, 100))
      gm.expectConsistent()
      await gm.send('map:undo', {})
      gm.expectConsistent()
      await gm.send('map:undo', {})
      // The room is gone; the door is the GM's and stays.
      expect([...gm.walls.keys()]).toEqual([doorId])
      await gm.send('map:redo', {})
      gm.expectConsistent()
    })

    it('leaves the GM’s own walls alone', async () => {
      const gm = await connect({ cookie })
      const id = newId('wal')
      await gm.send('wall:save', { wall: { ...door([150, 150], [250, 250], id), kind: 'wall' } })
      const mine = gm.walls.get(id)
      await gm.draw('carve', rect(100, 100, 300, 300))
      await gm.draw('fill', rect(0, 0, 2000, 1000))
      expect([...gm.walls.values()]).toEqual([mine])
    })
  })

  describe('resizing', () => {
    it('locks cell size and offset once something is carved', async () => {
      expect((await patchScene(scene.id, { gridSize: 80, offsetX: 5 })).statusCode).toBe(200)
      expect((await patchScene(scene.id, { gridSize: 100, offsetX: 0 })).statusCode).toBe(200)
      const gm = await connect({ cookie })
      await gm.draw('carve', rect(0, 0, 300, 300))
      const locked = 'Clear the drawing before changing its grid.'
      for (const change of [{ gridSize: 50 }, { offsetX: 10 }, { offsetY: -3 }]) {
        expect((await patchScene(scene.id, change)).json().message).toBe(locked)
        expect(await gm.send('scene:update', { patch: change })).toEqual([locked])
      }
      // Everything else still changes.
      expect((await patchScene(scene.id, { ambientLight: 0.5, name: 'Lit' })).statusCode).toBe(200)
      await gm.send('map:clear', {})
      expect((await patchScene(scene.id, { gridSize: 50 })).statusCode).toBe(200)
    })

    for (const way of ['http', 'socket'] as const) {
      it(`crops instead of stretching, over ${way}`, async () => {
        const gm = await connect({ cookie })
        await gm.draw('carve', rect(100, 100, 1500, 300))
        const token = [...gm.tokens.values()][0]!
        await gm.send('token:move', { id: token.id, x: 1400, y: 200 })
        const size = { width: 1000, height: 800 }
        if (way === 'http') await patchScene(scene.id, size)
        else await gm.send('scene:update', { patch: size })
        await gm.settle()

        expect(gm.scene).toMatchObject(size)
        expect(gm.drawing!.rings).toEqual([
          [
            [100, 100],
            [1000, 100],
            [1000, 400],
            [100, 400],
          ],
        ])
        // Earlier floors may not fit any more.
        expect(gm.drawing).toMatchObject({ canUndo: false, canRedo: false })
        gm.expectConsistent()
        expect(gm.tokens.get(token.id)).toMatchObject({ x: 1000, y: 200, w: token.w })

        const rev = gm.rev
        await gm.send('map:undo', {})
        expect(gm.rev).toBe(rev)
      })
    }

    it('does the same with no table open', async () => {
      const gm = await connect({ cookie })
      await gm.draw('carve', rect(100, 100, 1500, 300))
      const token = [...gm.tokens.values()][0]!
      await gm.send('token:move', { id: token.id, x: 1400, y: 200 })
      await closeAll()
      expect((await patchScene(scene.id, { width: 1000 })).statusCode).toBe(200)
      const again = await connect({ cookie })
      expect(again.drawing!.rings[0]).toContainEqual([1000, 400])
      again.expectConsistent()
      expect(again.tokens.get(token.id)).toMatchObject({ x: 1000, y: 200 })

      // Growing it changes nothing that is there.
      const rings = again.drawing!.rings
      await closeAll()
      await patchScene(scene.id, { width: 3000, height: 3000 })
      const grown = await connect({ cookie })
      expect(grown.drawing!.rings).toEqual(rings)
      grown.expectConsistent()
    })
  })

  describe('export and import', () => {
    const importArchive = async (archive: Buffer) => {
      const form = multipart('deeps.vtt.zip', 'application/zip', archive)
      return app.inject({
        method: 'POST',
        url: '/api/campaigns/import',
        headers: { cookie, 'content-type': form.contentType },
        payload: form.body,
      })
    }
    const exported = async () =>
      (
        await app.inject({
          method: 'GET',
          url: `/api/campaigns/${campaignId}/export`,
          headers: { cookie },
        })
      ).rawPayload

    it('carries floors and derived walls over', async () => {
      const gm = await connect({ cookie })
      await gm.draw('carve', rect(100, 100, 300, 300))
      await gm.draw('carve', circle(400, 250, 120))
      const rings = gm.drawing!.rings
      const original = keysOf(gm.derived().map((wall) => wall.points))
      await patchScene(scene.id, { name: 'Exported cellar' })
      await closeAll()

      const response = await importArchive(await exported())
      expect(response.statusCode).toBe(201)
      const detail = (
        await app.inject({
          method: 'GET',
          url: `/api/campaigns/${response.json().campaign.id}`,
          headers: { cookie },
        })
      ).json()
      const copy = detail.scenes.find((s: Scene) => s.name === 'Exported cellar') as Scene
      expect(copy.mapKind).toBe('drawn')
      expect(copy.id).not.toBe(scene.id)

      const home = campaignId
      campaignId = response.json().campaign.id
      await openTable(copy)
      campaignId = home
      const there = await connect({ cookie })
      expect(there.drawing!.rings).toEqual(rings)
      expect(keysOf(there.derived().map((wall) => wall.points))).toEqual(original)
      // And it is still drawable.
      expect(await there.draw('carve', rect(600, 600, 100, 100))).toBe(true)
      there.expectConsistent()
    })

    it('imports archives made before map drawing existed', async () => {
      const entries = readZip(await exported(), {
        maxEntries: 1000,
        maxEntrySize: 1e9,
        maxTotalSize: 1e10,
      })
      const old = entries.map((entry) => {
        if (entry.name !== 'campaign.json') return entry
        const data = JSON.parse(entry.data.toString('utf8'))
        delete data.drawings
        for (const item of data.scenes) delete item.mapKind
        for (const item of data.walls) delete item.source
        return { ...entry, data: Buffer.from(JSON.stringify(data)) }
      })
      const response = await importArchive(writeZip(old))
      expect(response.statusCode).toBe(201)
      const detail = (
        await app.inject({
          method: 'GET',
          url: `/api/campaigns/${response.json().campaign.id}`,
          headers: { cookie },
        })
      ).json()
      expect(detail.scenes.every((s: Scene) => s.mapKind === 'image')).toBe(true)
    })
  })
})
