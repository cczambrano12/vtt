import { HEX_WIDTH } from '@vtt/shared'
import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  createTestApp,
  listen,
  once,
  openSocket,
  sessionCookie,
  waitConnected,
  type TestContext,
} from './helpers'

/**
 * Recalibrating the cell size keeps tokens the same number of cells and
 * lights the same number of feet (tokens and radii are stored in map pixels).
 */
describe('grid recalibration rescales tokens and lights', () => {
  let ctx: TestContext
  let app: FastifyInstance
  let url = ''
  let cookie = ''
  let campaignId = ''

  const scene = async (name: string) => {
    const response = await app.inject({
      method: 'POST',
      url: `/api/campaigns/${campaignId}/scenes`,
      headers: { cookie },
      payload: { name },
    })
    return response.json().scene.id as string
  }
  const patchScene = (sceneId: string, payload: Record<string, unknown>) =>
    app.inject({ method: 'PATCH', url: `/api/scenes/${sceneId}`, headers: { cookie }, payload })

  /** Opens a GM table on the scene with one torch-bearing token and a fixed light. */
  const seat = async (sceneId: string) => {
    const created = await app.inject({
      method: 'POST',
      url: `/api/campaigns/${campaignId}/sessions`,
      headers: { cookie },
      payload: { sceneId, ttlHours: 24, maxUses: 5 },
    })
    const socket = openSocket(url, { cookie, sessionId: created.json().session.id })
    const snapshot = once(socket, 'snapshot')
    await waitConnected(socket)
    await snapshot
    let next = once<{ ops: { coll: string; data: Record<string, unknown> }[] }>(socket, 'patch')
    socket.emit('token:add', {
      token: {
        name: 'Ogre',
        kind: 'monster',
        assetId: null,
        x: 500,
        y: 400,
        w: 180,
        h: 180,
        rotation: 0,
        z: 1,
        locked: false,
        ownerMemberId: null,
        stats: {},
        conditions: [],
        light: { enabled: true, radius: 600, color: '#ffb35c', intensity: 1 },
      },
    })
    const tokenId = (await next).ops[0]!.data.id as string
    next = once(socket, 'patch')
    socket.emit('light:save', {
      light: { x: 300, y: 300, radius: 1200, color: '#ffb35c', intensity: 1, enabled: true },
    })
    const lightId = (await next).ops[0]!.data.id as string
    return { socket, tokenId, lightId }
  }

  beforeAll(async () => {
    ctx = await createTestApp()
    app = ctx.app
    url = await listen(app)
    const setup = await app.inject({
      method: 'POST',
      url: '/api/auth/setup',
      payload: { name: 'Keeper', password: 'rescale test password' },
    })
    cookie = sessionCookie(setup)
    const campaign = await app.inject({
      method: 'POST',
      url: '/api/campaigns',
      headers: { cookie },
      payload: { name: 'Rescale', description: '' },
    })
    campaignId = campaign.json().campaign.id
  })

  afterAll(async () => {
    await ctx.cleanup()
  })

  it('scales a live table in the same patch as the new calibration', async () => {
    const sceneId = await scene('Live')
    await patchScene(sceneId, { gridType: 'square', gridSize: 100 })
    const { socket, tokenId, lightId } = await seat(sceneId)

    const patch = once<{ rev: number; ops: { coll: string; id: string; data: any }[] }>(
      socket,
      'patch',
    )
    expect((await patchScene(sceneId, { gridSize: 150 })).statusCode).toBe(200)
    const { ops } = await patch
    expect(ops.find((op) => op.coll === 'scene')!.data.gridSize).toBe(150)
    const token = ops.find((op) => op.coll === 'tokens' && op.id === tokenId)!.data
    expect([token.w, token.h, token.light.radius]).toEqual([270, 270, 900])
    expect([token.x, token.y]).toEqual([500, 400]) // positions stay on the map
    expect(ops.find((op) => op.coll === 'lights' && op.id === lightId)!.data.radius).toBe(1800)

    // A change that is not the cell size leaves them alone.
    const next = once<{ ops: { coll: string }[] }>(socket, 'patch')
    await patchScene(sceneId, { offsetX: 12 })
    expect((await next).ops.map((op) => op.coll)).toEqual(['scene'])
    socket.disconnect()
  })

  it('scales the stored rows when no table is open, and survives a reload', async () => {
    const sceneId = await scene('Stored')
    await patchScene(sceneId, { gridType: 'square', gridSize: 100 })
    const { socket, tokenId, lightId } = await seat(sceneId)
    socket.disconnect()
    await new Promise((resolve) => setTimeout(resolve, 100)) // the room closes

    await patchScene(sceneId, { gridSize: 50 })
    const { sqlite } = await import('../src/db/client')
    const token = sqlite.prepare('select w, h, light from tokens where id = ?').get(tokenId) as {
      w: number
      h: number
      light: string
    }
    expect([token.w, token.h, JSON.parse(token.light).radius]).toEqual([90, 90, 300])
    const light = sqlite.prepare('select radius from lights where id = ?').get(lightId) as {
      radius: number
    }
    expect(light.radius).toBe(600)
  })

  it('moves walls, tokens and lights with the map image when it is resized', async () => {
    const sceneId = await scene('Stretch')
    await patchScene(sceneId, { gridType: 'square', gridSize: 100, width: 4000, height: 2000 })
    const { socket, tokenId, lightId } = await seat(sceneId)
    const next = once<{ ops: { data: { id: string } }[] }>(socket, 'patch')
    socket.emit('walls:batch', {
      put: [
        {
          points: [
            [1000, 500],
            [2000, 500],
          ],
          kind: 'wall',
          open: false,
          blocksLight: true,
          blocksMove: true,
          secret: false,
        },
      ],
      del: [],
    })
    const wallId = (await next).ops[0]!.data.id

    // Map scaled to 101.5 %: the image (and so everything on it) stretches.
    const patch = once<{ ops: { coll: string; id: string; data: any }[] }>(socket, 'patch')
    await patchScene(sceneId, { width: 4060, height: 2030 })
    const { ops } = await patch
    const token = ops.find((op) => op.coll === 'tokens' && op.id === tokenId)!.data
    expect([token.x, token.y]).toEqual([507.5, 406])
    expect([token.w, token.light.radius]).toEqual([180, 600]) // cells and feet unchanged
    const light = ops.find((op) => op.coll === 'lights' && op.id === lightId)!.data
    expect([light.x, light.y, light.radius]).toEqual([304.5, 304.5, 1200])
    expect(ops.find((op) => op.coll === 'walls' && op.id === wallId)!.data.points).toEqual([
      [1015, 507.5],
      [2030, 507.5],
    ])
    socket.disconnect()
  })

  it('keeps token sizes but rescales light reach when only the grid type changes', async () => {
    const sceneId = await scene('Type')
    await patchScene(sceneId, { gridType: 'square', gridSize: 100 })
    const { socket, tokenId, lightId } = await seat(sceneId)
    const patch = once<{ ops: { coll: string; id: string; data: any }[] }>(socket, 'patch')
    await patchScene(sceneId, { gridType: 'hex' })
    const { ops } = await patch
    const token = ops.find((op) => op.coll === 'tokens' && op.id === tokenId)!.data
    expect([token.w, token.h]).toEqual([180, 180])
    // A 30 ft torch is 6 cells: 6 hex pitches now, not 6 square widths.
    expect(token.light.radius).toBeCloseTo(600 * HEX_WIDTH, 1)
    expect(ops.find((op) => op.coll === 'lights' && op.id === lightId)!.data.radius).toBeCloseTo(
      1200 * HEX_WIDTH,
      1,
    )
    socket.disconnect()
  })
})
