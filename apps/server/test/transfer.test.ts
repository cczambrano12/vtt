import { inflateRawSync } from 'node:zlib'
import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { readZip, writeZip, ZipError } from '../src/lib/zip'
import {
  createTestApp,
  listen,
  multipart,
  once,
  openSocket,
  samplePng,
  sessionCookie,
  waitConnected,
  type TestContext,
} from './helpers'

const LIMITS = { maxEntries: 100, maxEntrySize: 10_000_000, maxTotalSize: 50_000_000 }

describe('zip', () => {
  it('round-trips stored and deflated entries', () => {
    const entries = [
      { name: 'campaign.json', data: Buffer.from(JSON.stringify({ hello: 'x'.repeat(5000) })) },
      { name: 'files/a.webp', data: Buffer.from([1, 2, 3, 4, 5]) },
      { name: 'files/ünicode.txt', data: Buffer.from('ok') },
    ]
    const archive = writeZip(entries)
    const back = readZip(archive, LIMITS)
    expect(back.map((entry) => entry.name)).toEqual(entries.map((entry) => entry.name))
    expect(back.map((entry) => entry.data.toString('hex'))).toEqual(
      entries.map((entry) => entry.data.toString('hex')),
    )
    // The JSON compressed; the WebP was stored as is.
    expect(archive.length).toBeLessThan(5000)
  })

  it('refuses a bomb that inflates past its declared size', () => {
    const archive = writeZip([{ name: 'campaign.json', data: Buffer.alloc(100_000, 0x41) }])
    // Lie in the central directory: claim 10 bytes.
    const central = archive.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]))
    archive.writeUInt32LE(10, central + 24)
    expect(() => readZip(archive, LIMITS)).toThrow(/declared size/)
  })

  it('refuses archives over the limits, corrupt data and non-zips', () => {
    const big = writeZip([{ name: 'a.json', data: Buffer.alloc(2000) }])
    expect(() => readZip(big, { ...LIMITS, maxEntrySize: 1000 })).toThrow(/too large/)
    const many = writeZip(
      Array.from({ length: 5 }, (_, i) => ({ name: `${i}.json`, data: Buffer.from('x') })),
    )
    expect(() => readZip(many, { ...LIMITS, maxEntries: 3 })).toThrow(/Too many/)
    const corrupt = writeZip([{ name: 'a.webp', data: Buffer.from('abcdef') }])
    const at = 30 + 'a.webp'.length + 2 // a byte inside the stored data
    corrupt.writeUInt8(corrupt.readUInt8(at) ^ 0xff, at)
    expect(() => readZip(corrupt, LIMITS)).toThrow(ZipError)
    expect(() => readZip(Buffer.from('not a zip at all, honestly'), LIMITS)).toThrow(/Not a ZIP/)
  })

  it('writes standard raw DEFLATE that another inflater reads back', () => {
    const json = Buffer.from('{"a":' + '1,'.repeat(500) + '1}')
    const archive = writeZip([{ name: 'campaign.json', data: json }])
    const dataAt = 30 + 'campaign.json'.length
    const size = archive.readUInt32LE(18)
    expect(archive.readUInt16LE(8)).toBe(8) // method: deflate
    expect(inflateRawSync(archive.subarray(dataAt, dataAt + size)).equals(json)).toBe(true)
  })
})

describe('campaign export and import', () => {
  let ctx: TestContext
  let app: FastifyInstance
  let cookie = ''
  let campaignId = ''
  let sceneId = ''
  let mapId = ''

  const upload = async (name: string, kind: string, png: Buffer) => {
    const form = multipart(name, 'image/png', png)
    const response = await app.inject({
      method: 'POST',
      url: `/api/campaigns/${campaignId}/assets?kind=${kind}`,
      headers: { cookie, 'content-type': form.contentType },
      payload: form.body,
    })
    expect(response.statusCode).toBe(201)
    return response.json().asset.id as string
  }

  beforeAll(async () => {
    ctx = await createTestApp()
    app = ctx.app
    const url = await listen(app)
    const setup = await app.inject({
      method: 'POST',
      url: '/api/auth/setup',
      payload: { name: 'Keeper', password: 'transfer test password' },
    })
    cookie = sessionCookie(setup)
    const campaign = await app.inject({
      method: 'POST',
      url: '/api/campaigns',
      headers: { cookie },
      payload: { name: 'Sunken Vault', description: 'An old crypt.' },
    })
    campaignId = campaign.json().campaign.id
    sceneId = campaign.json().scenes[0].id

    // A map big enough to get a preview and tiles, token art, and a handout.
    mapId = await upload('vault.png', 'map', await samplePng(5000, 3000))
    const artId = await upload('ogre.png', 'token', await samplePng(128, 128))
    await upload('letter.png', 'handout', await samplePng(300, 200))
    await app.inject({
      method: 'PATCH',
      url: `/api/scenes/${sceneId}`,
      headers: { cookie },
      payload: { mapAssetId: mapId, width: 5000, height: 3000, gridType: 'hex', gridSize: 120 },
    })

    const created = await app.inject({
      method: 'POST',
      url: `/api/campaigns/${campaignId}/sessions`,
      headers: { cookie },
      payload: { sceneId, ttlHours: 24, maxUses: 10 },
    })
    const socket = openSocket(url, { cookie, sessionId: created.json().session.id })
    const snapshot = once(socket, 'snapshot')
    await waitConnected(socket)
    await snapshot
    const patched = () => once(socket, 'patch')
    let next = patched()
    socket.emit('token:add', {
      token: {
        name: 'Ogre',
        kind: 'monster',
        assetId: artId,
        x: 500,
        y: 500,
        w: 120,
        h: 120,
        rotation: 0,
        z: 1,
        locked: true,
        ownerMemberId: null,
        stats: { hp: 22, maxHp: 30 },
        conditions: ['poisoned'],
        light: null,
      },
    })
    await next
    next = patched()
    socket.emit('walls:batch', {
      put: [
        {
          points: [
            [100, 100],
            [900, 100],
            [900, 700],
          ],
          kind: 'wall',
          open: false,
          blocksLight: true,
          blocksMove: true,
          secret: false,
        },
        {
          points: [
            [900, 300],
            [900, 500],
          ],
          kind: 'door',
          open: true,
          blocksLight: true,
          blocksMove: true,
          secret: false,
        },
      ],
      del: [],
    })
    await next
    next = patched()
    socket.emit('light:save', {
      light: { x: 400, y: 400, radius: 600, color: '#ffb35c', intensity: 1, enabled: true },
    })
    await next
    socket.disconnect()
  })

  afterAll(async () => {
    await ctx.cleanup()
  })

  const importArchive = (archive: Buffer) => {
    const form = multipart('vault.vtt.zip', 'application/zip', archive)
    return app.inject({
      method: 'POST',
      url: '/api/campaigns/import',
      headers: { cookie, 'content-type': form.contentType },
      payload: form.body,
    })
  }

  let archive: Buffer

  it('exports a campaign as a zip with its content and files', async () => {
    const response = await app.inject({
      method: 'GET',
      url: `/api/campaigns/${campaignId}/export`,
      headers: { cookie },
    })
    expect(response.statusCode).toBe(200)
    expect(response.headers['content-type']).toBe('application/zip')
    expect(response.headers['content-disposition']).toContain('sunken-vault.vtt.zip')
    archive = response.rawPayload
    const names = readZip(archive, { maxEntries: 1000, maxEntrySize: 1e9, maxTotalSize: 1e10 }).map(
      (e) => e.name,
    )
    expect(names).toContain('campaign.json')
    expect(
      names.filter((name) => name.startsWith('files/uploads/') && !name.includes('preview')),
    ).toHaveLength(3)
    expect(names.some((name) => name.endsWith('.preview.webp'))).toBe(true)
    expect(names.filter((name) => name.startsWith('files/tiles/')).length).toBeGreaterThan(1)
    expect(names.filter((name) => name.startsWith('files/thumbs/'))).toHaveLength(3)
  })

  it('imports it as a new campaign with the same content and new ids', async () => {
    const response = await importArchive(archive)
    expect(response.statusCode).toBe(201)
    const imported = response.json().campaign
    expect(imported.name).toBe('Sunken Vault (imported)')
    expect(imported.id).not.toBe(campaignId)

    const detail = (
      await app.inject({ method: 'GET', url: `/api/campaigns/${imported.id}`, headers: { cookie } })
    ).json()
    expect(detail.assets).toHaveLength(3)
    expect(detail.scenes).toHaveLength(1)
    const scene = detail.scenes[0]
    expect(scene.id).not.toBe(sceneId)
    expect(scene.gridType).toBe('hex')
    expect(scene.mapAssetId).not.toBe(mapId)
    expect(detail.assets.map((asset: { id: string }) => asset.id)).toContain(scene.mapAssetId)

    // The new map serves its file, preview and a tile.
    for (const suffix of ['file', 'preview', 'thumb', 'tiles/0/0']) {
      const file = await app.inject({
        method: 'GET',
        url: `/api/assets/${scene.mapAssetId}/${suffix}`,
        headers: { cookie },
      })
      expect(file.statusCode, suffix).toBe(200)
    }

    // Tokens, walls and lights came along with remapped references.
    const { sqlite } = await import('../src/db/client')
    const token = sqlite.prepare('select * from tokens where scene_id = ?').get(scene.id) as Record<
      string,
      unknown
    >
    expect(token.name).toBe('Ogre')
    expect(JSON.parse(token.stats as string)).toEqual({ hp: 22, maxHp: 30 })
    expect(detail.assets.map((asset: { id: string }) => asset.id)).toContain(token.asset_id)
    const wallCount = sqlite
      .prepare('select count(*) as n from walls where scene_id = ?')
      .get(scene.id) as { n: number }
    const lightCount = sqlite
      .prepare('select count(*) as n from lights where scene_id = ?')
      .get(scene.id) as { n: number }
    expect(wallCount.n).toBe(2)
    expect(lightCount.n).toBe(1)
  })

  it('refuses archives that try path traversal, carry a tampered file or are not exports', async () => {
    const entries = readZip(archive, { maxEntries: 1000, maxEntrySize: 1e9, maxTotalSize: 1e10 })

    const traversal = writeZip([
      ...entries,
      { name: 'files/../../../etc/evil.webp', data: Buffer.from('x') },
    ])
    const refused = await importArchive(traversal)
    expect(refused.statusCode).toBe(400)
    expect(refused.json().message).toMatch(/Unexpected file/)

    const tampered = writeZip(
      entries.map((entry) =>
        entry.name.startsWith('files/uploads/') && !entry.name.includes('preview')
          ? { ...entry, data: Buffer.concat([entry.data, Buffer.from('!')]) }
          : entry,
      ),
    )
    const corrupted = await importArchive(tampered)
    expect(corrupted.statusCode).toBe(400)
    expect(corrupted.json().message).toMatch(/corrupted/)

    const junk = await importArchive(
      writeZip([{ name: 'campaign.json', data: Buffer.from('{"format":"other"}') }]),
    )
    expect(junk.statusCode).toBe(400)

    const players = await app.inject({ method: 'GET', url: `/api/campaigns/${campaignId}/export` })
    expect(players.statusCode).toBe(401)
  })
})
