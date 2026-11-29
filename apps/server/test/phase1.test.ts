import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createTestApp, multipart, samplePng, sessionCookie, type TestContext } from './helpers'

const PASSWORD = 'correct horse battery staple'

describe('Phase 1 HTTP surface', () => {
  let ctx: TestContext
  let app: FastifyInstance
  let cookie = ''
  let campaignId = ''
  let sceneId = ''
  let assetId = ''

  beforeAll(async () => {
    ctx = await createTestApp()
    app = ctx.app
  })

  afterAll(async () => {
    await ctx.cleanup()
  })

  const gm = () => ({ cookie })

  it('reports that first-run setup is required', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/auth/me' })
    expect(response.statusCode).toBe(200)
    expect(response.json()).toEqual({ setupRequired: true, user: null })
  })

  it('rejects a login before any account exists', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { password: PASSWORD },
    })
    expect(response.statusCode).toBe(401)
    expect(response.json().code).toBe('invalid_credentials')
  })

  it('creates the GM account and sets an httpOnly cookie', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/auth/setup',
      payload: { name: 'Keeper', password: PASSWORD },
    })
    expect(response.statusCode).toBe(201)
    expect(response.json().user.name).toBe('Keeper')
    cookie = sessionCookie(response)

    const setCookie = response.headers['set-cookie']
    expect(String(setCookie)).toContain('HttpOnly')
    expect(String(setCookie)).toContain('SameSite=Lax')
  })

  it('refuses a second setup', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/auth/setup',
      payload: { name: 'Other', password: PASSWORD },
    })
    expect(response.statusCode).toBe(409)
    expect(response.json().code).toBe('setup_complete')
  })

  it('logs out, rejects a wrong password, and logs back in', async () => {
    const out = await app.inject({
      method: 'POST',
      url: '/api/auth/logout',
      headers: gm(),
    })
    expect(out.statusCode).toBe(200)

    const anonymous = await app.inject({ method: 'GET', url: '/api/auth/me' })
    expect(anonymous.json().user).toBeNull()

    const wrong = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { password: 'not-the-password' },
    })
    expect(wrong.statusCode).toBe(401)

    const ok = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { password: PASSWORD },
    })
    expect(ok.statusCode).toBe(200)
    cookie = sessionCookie(ok)

    const me = await app.inject({ method: 'GET', url: '/api/auth/me', headers: gm() })
    expect(me.json().user.name).toBe('Keeper')
    expect(me.json().setupRequired).toBe(false)
  })

  it('guards the GM routes with the session cookie', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/campaigns' })
    expect(response.statusCode).toBe(401)
  })

  it('creates a campaign with a starter scene', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/campaigns',
      headers: gm(),
      payload: { name: 'The Sunken Keep', description: 'A test crawl.' },
    })
    expect(response.statusCode).toBe(201)

    const detail = response.json()
    campaignId = detail.campaign.id
    expect(detail.campaign.name).toBe('The Sunken Keep')
    expect(detail.campaign.sceneCount).toBe(1)
    expect(detail.scenes).toHaveLength(1)
    expect(detail.scenes[0].name).toBe('Scene 1')
    expect(detail.assets).toEqual([])
    expect(detail.liveSession).toBeNull()
    sceneId = detail.scenes[0].id

    const list = await app.inject({ method: 'GET', url: '/api/campaigns', headers: gm() })
    expect(list.json().campaigns).toHaveLength(1)
    expect(list.json().campaigns[0].sceneCount).toBe(1)
  })

  it('adds, renames and deletes a scene', async () => {
    const created = await app.inject({
      method: 'POST',
      url: `/api/campaigns/${campaignId}/scenes`,
      headers: gm(),
      payload: { name: 'Crypt' },
    })
    expect(created.statusCode).toBe(201)
    const scene = created.json().scene
    expect(scene.sort).toBe(1)

    const renamed = await app.inject({
      method: 'PATCH',
      url: `/api/scenes/${scene.id}`,
      headers: gm(),
      payload: { name: 'Lower Crypt', gridSize: 64, ambientLight: 0.2 },
    })
    expect(renamed.statusCode).toBe(200)
    expect(renamed.json().scene.name).toBe('Lower Crypt')
    expect(renamed.json().scene.gridSize).toBe(64)
    expect(renamed.json().scene.ambientLight).toBeCloseTo(0.2)

    const deleted = await app.inject({
      method: 'DELETE',
      url: `/api/scenes/${scene.id}`,
      headers: gm(),
    })
    expect(deleted.statusCode).toBe(204)

    const detail = await app.inject({
      method: 'GET',
      url: `/api/campaigns/${campaignId}`,
      headers: gm(),
    })
    expect(detail.json().scenes).toHaveLength(1)
  })

  it('uploads a PNG, re-encodes it, and serves file and thumbnail', async () => {
    const png = await samplePng(32, 24)
    const form = multipart('map.png', 'image/png', png)

    const response = await app.inject({
      method: 'POST',
      url: `/api/campaigns/${campaignId}/assets?kind=map`,
      headers: { ...gm(), 'content-type': form.contentType },
      payload: form.body,
    })
    expect(response.statusCode).toBe(201)

    const asset = response.json().asset
    assetId = asset.id
    expect(asset.kind).toBe('map')
    expect(asset.mime).toBe('image/webp')
    expect(asset.width).toBe(32)
    expect(asset.height).toBe(24)
    expect(asset.hasThumb).toBe(true)
    expect(asset.sha256).toMatch(/^[0-9a-f]{64}$/)

    const file = await app.inject({
      method: 'GET',
      url: `/api/assets/${assetId}/file`,
      headers: gm(),
    })
    expect(file.statusCode).toBe(200)
    expect(file.headers['content-type']).toBe('image/webp')
    expect(file.headers['cache-control']).toContain('immutable')

    const thumb = await app.inject({
      method: 'GET',
      url: `/api/assets/${assetId}/thumb`,
      headers: gm(),
    })
    expect(thumb.statusCode).toBe(200)
    expect(thumb.headers['content-type']).toBe('image/webp')

    // Attach the map to the scene.
    const attached = await app.inject({
      method: 'PATCH',
      url: `/api/scenes/${sceneId}`,
      headers: gm(),
      payload: { mapAssetId: assetId },
    })
    expect(attached.statusCode).toBe(200)
    expect(attached.json().scene.mapAssetId).toBe(assetId)
  })

  it('tiles and previews an oversized map', async () => {
    const png = await samplePng(4100, 120)
    const form = multipart('long-map.png', 'image/png', png)

    const response = await app.inject({
      method: 'POST',
      url: `/api/campaigns/${campaignId}/assets?kind=map`,
      headers: { ...gm(), 'content-type': form.contentType },
      payload: form.body,
    })
    expect(response.statusCode).toBe(201)

    const asset = response.json().asset
    expect(asset.width).toBe(4100)
    expect(asset.height).toBe(120)

    const meta = await app.inject({
      method: 'GET',
      url: `/api/assets/${asset.id}/meta`,
      headers: gm(),
    })
    expect(meta.statusCode).toBe(200)
    expect(meta.json().preview).toBe(true)
    expect(meta.json().tileManifest).toEqual({
      tileSize: 2048,
      cols: 3,
      rows: 1,
      width: 4100,
      height: 120,
    })

    const tile = await app.inject({
      method: 'GET',
      url: `/api/assets/${asset.id}/tiles/2/0`,
      headers: gm(),
    })
    expect(tile.statusCode).toBe(200)
    expect(tile.headers['content-type']).toBe('image/webp')

    const outOfRange = await app.inject({
      method: 'GET',
      url: `/api/assets/${asset.id}/tiles/3/0`,
      headers: gm(),
    })
    expect(outOfRange.statusCode).toBe(404)

    const preview = await app.inject({
      method: 'GET',
      url: `/api/assets/${asset.id}/preview`,
      headers: gm(),
    })
    expect(preview.statusCode).toBe(200)
    expect(preview.headers['content-type']).toBe('image/webp')
  })

  it('rejects a non-image upload', async () => {
    const form = multipart('notes.txt', 'text/plain', Buffer.from('not an image'))
    const response = await app.inject({
      method: 'POST',
      url: `/api/campaigns/${campaignId}/assets?kind=handout`,
      headers: { ...gm(), 'content-type': form.contentType },
      payload: form.body,
    })
    expect(response.statusCode).toBe(415)
    expect(response.json().code).toBe('unsupported_image')
  })

  it('hides asset bytes from anonymous callers', async () => {
    const response = await app.inject({ method: 'GET', url: `/api/assets/${assetId}/file` })
    expect(response.statusCode).toBe(401)
  })

  it('starts a session and mints an invite', async () => {
    const response = await app.inject({
      method: 'POST',
      url: `/api/campaigns/${campaignId}/sessions`,
      headers: gm(),
      payload: { sceneId, ttlHours: 24, maxUses: 5 },
    })
    expect(response.statusCode).toBe(201)

    const created = response.json()
    expect(created.session.status).toBe('live')
    expect(created.invite.code).toHaveLength(22)
    expect(created.invite.url).toContain(`/j/${created.invite.code}`)
    expect(created.invite.maxUses).toBe(5)

    const detail = await app.inject({
      method: 'GET',
      url: `/api/campaigns/${campaignId}`,
      headers: gm(),
    })
    expect(detail.json().liveSession.session.id).toBe(created.session.id)
    expect(detail.json().liveSession.invites[0].code).toBe(created.invite.code)

    // Remember it for the join tests.
    ;(globalThis as { __invite?: string }).__invite = created.invite.code
  })

  it('previews an invite without authentication', async () => {
    const code = (globalThis as { __invite?: string }).__invite
    if (!code) throw new Error('missing invite')

    const response = await app.inject({ method: 'GET', url: `/api/join/${code}` })
    expect(response.statusCode).toBe(200)
    expect(response.json()).toMatchObject({
      campaignName: 'The Sunken Keep',
      sceneName: 'Scene 1',
      remainingUses: 5,
      full: false,
    })
  })

  it('joins and refresh-rejoins the same seat', async () => {
    const code = (globalThis as { __invite?: string }).__invite
    if (!code) throw new Error('missing invite')

    const first = await app.inject({
      method: 'POST',
      url: `/api/join/${code}`,
      payload: { displayName: 'Ara' },
    })
    expect(first.statusCode).toBe(201)
    const joined = first.json()
    expect(joined.member.displayName).toBe('Ara')
    expect(joined.member.role).toBe('player')
    expect(joined.guestKey).toHaveLength(32)
    expect(joined.memberToken).toContain('.')
    expect(joined.isGm).toBe(false)

    const refresh = await app.inject({
      method: 'POST',
      url: `/api/join/${code}`,
      payload: { displayName: 'Ara the Bold', guestKey: joined.guestKey },
    })
    expect(refresh.statusCode).toBe(200)
    expect(refresh.json().member.id).toBe(joined.member.id)
    expect(refresh.json().member.displayName).toBe('Ara the Bold')
    expect(refresh.json().guestKey).toBe(joined.guestKey)
  })

  it('requires a name for a brand new seat', async () => {
    const code = (globalThis as { __invite?: string }).__invite
    if (!code) throw new Error('missing invite')

    const response = await app.inject({ method: 'POST', url: `/api/join/${code}`, payload: {} })
    expect(response.statusCode).toBe(400)
    expect(response.json().code).toBe('display_name_required')
  })

  it('enforces the invite usage cap', async () => {
    const created = await app.inject({
      method: 'POST',
      url: `/api/campaigns/${campaignId}/sessions`,
      headers: gm(),
      payload: { sceneId, maxUses: 1 },
    })
    const code = created.json().invite.code
    expect(code).toBeTruthy()

    const first = await app.inject({
      method: 'POST',
      url: `/api/join/${code}`,
      payload: { displayName: 'Bram' },
    })
    expect(first.statusCode).toBe(201)

    const second = await app.inject({
      method: 'POST',
      url: `/api/join/${code}`,
      payload: { displayName: 'Cleo' },
    })
    expect(second.statusCode).toBe(410)
    expect(second.json().code).toBe('invite_full')

    ;(globalThis as { __lastInvite?: string }).__lastInvite = code
  })

  it('revokes an invite and blocks new guests', async () => {
    const code = (globalThis as { __lastInvite?: string }).__lastInvite
    if (!code) throw new Error('missing invite')

    const detail = await app.inject({
      method: 'GET',
      url: `/api/campaigns/${campaignId}`,
      headers: gm(),
    })
    const invite = detail.json().liveSession.invites.find((i: { code: string }) => i.code === code)
    expect(invite).toBeTruthy()

    const revoked = await app.inject({
      method: 'POST',
      url: `/api/invites/${invite.id}/revoke`,
      headers: gm(),
    })
    expect(revoked.statusCode).toBe(200)
    expect(revoked.json().invite.revokedAt).toBeTypeOf('number')

    const blocked = await app.inject({
      method: 'POST',
      url: `/api/join/${code}`,
      payload: { displayName: 'Dara' },
    })
    expect(blocked.statusCode).toBe(410)
    expect(blocked.json().code).toBe('invite_revoked')
  })

  it('reports expired invites with a clear code', async () => {
    const created = await app.inject({
      method: 'POST',
      url: `/api/campaigns/${campaignId}/sessions`,
      headers: gm(),
      payload: { sceneId },
    })
    const invite = created.json().invite

    const { db } = await import('../src/db/client')
    const { invites } = await import('../src/db/schema')
    const { eq } = await import('drizzle-orm')
    db.update(invites)
      .set({ expiresAt: Date.now() - 1000 })
      .where(eq(invites.id, invite.id))
      .run()

    const preview = await app.inject({ method: 'GET', url: `/api/join/${invite.code}` })
    expect(preview.statusCode).toBe(410)
    expect(preview.json().code).toBe('invite_expired')
  })

  it('returns only the STUN servers when TURN is unconfigured', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/turn', headers: gm() })
    expect(response.statusCode).toBe(200)
    expect(response.json()).toEqual({
      enabled: false,
      ttl: 0,
      iceServers: [{ urls: ['stun:stun.cloudflare.com:3478'] }],
    })
  })
  it('answers 415, not 500, for an image whose header is fine but data is damaged', async () => {
    // A real-world reproducer: the header (and so the metadata) reads fine,
    // the compressed pixel data does not ("libpng read error").
    const damaged = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAAI0lEQVR42mP8z8Dwn4EIwDiqkL4K/zMw/P/PwMAwqoAeAAC9OAp/qvCHOgAAAABJRU5ErkJggg==',
      'base64',
    )
    const form = multipart('broken.png', 'image/png', damaged)
    const response = await app.inject({
      method: 'POST',
      url: `/api/campaigns/${campaignId}/assets?kind=handout`,
      headers: { ...gm(), 'content-type': form.contentType },
      payload: form.body,
    })
    expect(response.statusCode).toBe(415)
    expect(response.json().code).toBe('unsupported_image')
  })
})
