import { createReadStream, existsSync } from 'node:fs'
import { AssetKind, newId, type Asset } from '@vtt/shared'
import { and, desc, eq } from 'drizzle-orm'
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify'
import { requireGm, resolveGm } from '../auth/session'
import { verifyMemberToken, memberTokenFromHeader } from '../auth/member'
import { db } from '../db/client'
import { toAsset } from '../db/mappers'
import { assets, campaigns, scenes, sessions } from '../db/schema'
import { AppError } from './errors'
import {
  assetFilePath,
  previewFilePath,
  processImage,
  thumbFilePath,
  tileDirPath,
  type TileManifest,
} from '../storage/files'

type AssetRow = typeof assets.$inferSelect
type AssetKindType = Asset['kind']

const MAX_UPLOAD_BYTES = 50 * 1024 * 1024

function parseKind(value: unknown): AssetKindType {
  const result = AssetKind.safeParse(value ?? 'map')
  if (!result.success)
    throw new AppError(400, 'invalid_kind', 'kind must be map, token or handout.')
  return result.data
}

function assetRow(id: string): AssetRow {
  const row = db.select().from(assets).where(eq(assets.id, id)).get()
  if (!row) throw new AppError(404, 'not_found', 'Asset not found.')
  return row
}

const campaignExists = (campaignId: string): boolean =>
  db.select({ id: campaigns.id }).from(campaigns).where(eq(campaigns.id, campaignId)).get() !==
  undefined

/**
 * GM always; players may read assets that belong to a campaign they have a
 * live seat in. Asset ids are unguessable, but this keeps the file route from
 * being a pure capability URL once a session ends.
 */
function canViewAsset(request: FastifyRequest, row: AssetRow): boolean {
  if (resolveGm(request)) return true

  const token = verifyMemberToken(memberTokenFromHeader(request.headers['x-member-token']) ?? '')
  if (!token) return false

  const live = db
    .select({ campaignId: sessions.campaignId })
    .from(sessions)
    .where(and(eq(sessions.id, token.sessionId), eq(sessions.status, 'live')))
    .get()

  return live?.campaignId === row.campaignId
}

function sendFile(reply: FastifyReply, path: string, cache: boolean) {
  reply
    .header('content-type', 'image/webp')
    .header('x-content-type-options', 'nosniff')
    .header('cache-control', cache ? 'private, max-age=31536000, immutable' : 'private, no-store')
  return reply.send(createReadStream(path))
}

export const assetRoutes: FastifyPluginAsync = async (app) => {
  app.get('/campaigns/:id/assets', { preHandler: requireGm }, async (request) => {
    const { id: campaignId } = request.params as { id: string }
    if (!campaignExists(campaignId)) {
      throw new AppError(404, 'not_found', 'Campaign not found.')
    }

    const rows = db
      .select()
      .from(assets)
      .where(eq(assets.campaignId, campaignId))
      .orderBy(desc(assets.createdAt))
      .all()

    return { assets: rows.map(toAsset) }
  })

  app.post(
    '/campaigns/:id/assets',
    {
      preHandler: requireGm,
      config: { rateLimit: { max: 20, timeWindow: '1 minute' } },
    },
    async (request, reply) => {
      const { id: campaignId } = request.params as { id: string }
      if (!campaignExists(campaignId)) {
        throw new AppError(404, 'not_found', 'Campaign not found.')
      }

      const kind = parseKind((request.query as { kind?: string }).kind)
      const file = await request.file({ limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 } })
      if (!file) throw new AppError(400, 'no_file', 'Attach an image file.')

      const buffer = await file.toBuffer()
      if (buffer.byteLength === 0) throw new AppError(400, 'empty_file', 'The file is empty.')

      const processed = await processImage(buffer)
      const now = Date.now()
      const id = newId('ast')

      db.insert(assets)
        .values({
          id,
          campaignId,
          kind,
          originalName: file.filename.slice(0, 200) || 'upload',
          mime: 'image/webp',
          bytes: processed.bytes,
          sha256: processed.sha256,
          width: processed.width,
          height: processed.height,
          thumbPath: processed.thumbPath,
          previewPath: processed.previewPath,
          tileManifest: processed.tileManifest,
          createdAt: now,
        })
        .run()

      const created: AssetRow | undefined = db.select().from(assets).where(eq(assets.id, id)).get()
      if (!created) throw new AppError(500, 'internal', 'Failed to store the asset.')

      reply.code(201)
      return { asset: toAsset(created) }
    },
  )

  app.get('/assets/:id', async (request) => {
    const { id } = request.params as { id: string }
    const row = assetRow(id)
    if (!canViewAsset(request, row)) {
      throw new AppError(401, 'unauthorized', 'Not allowed to view this asset.')
    }
    return { asset: toAsset(row) }
  })

  app.get('/assets/:id/meta', async (request) => {
    const { id } = request.params as { id: string }
    const row = assetRow(id)
    if (!canViewAsset(request, row)) {
      throw new AppError(401, 'unauthorized', 'Not allowed to view this asset.')
    }
    return {
      asset: toAsset(row),
      tileManifest: (row.tileManifest as TileManifest | null) ?? null,
      preview: row.previewPath !== null,
    }
  })

  app.get('/assets/:id/file', async (request, reply) => {
    const { id } = request.params as { id: string }
    const row = assetRow(id)
    if (!canViewAsset(request, row)) {
      throw new AppError(401, 'unauthorized', 'Not allowed to view this asset.')
    }
    const path = assetFilePath(row.sha256)
    if (!existsSync(path)) throw new AppError(404, 'not_found', 'Asset file is missing.')
    return sendFile(reply, path, true)
  })

  app.get('/assets/:id/preview', async (request, reply) => {
    const { id } = request.params as { id: string }
    const row = assetRow(id)
    if (!canViewAsset(request, row)) {
      throw new AppError(401, 'unauthorized', 'Not allowed to view this asset.')
    }
    const preview = previewFilePath(row.sha256)
    const path = row.previewPath && existsSync(preview) ? preview : assetFilePath(row.sha256)
    if (!existsSync(path)) throw new AppError(404, 'not_found', 'Asset file is missing.')
    return sendFile(reply, path, true)
  })

  app.get('/assets/:id/thumb', async (request, reply) => {
    const { id } = request.params as { id: string }
    const row = assetRow(id)
    if (!canViewAsset(request, row)) {
      throw new AppError(401, 'unauthorized', 'Not allowed to view this asset.')
    }
    const thumb = thumbFilePath(row.sha256)
    const path = row.thumbPath && existsSync(thumb) ? thumb : assetFilePath(row.sha256)
    if (!existsSync(path)) throw new AppError(404, 'not_found', 'Asset file is missing.')
    return sendFile(reply, path, true)
  })

  app.get('/assets/:id/tiles/:col/:row', async (request, reply) => {
    const { id, col, row } = request.params as { id: string; col: string; row: string }
    const asset = assetRow(id)
    if (!canViewAsset(request, asset)) {
      throw new AppError(401, 'unauthorized', 'Not allowed to view this asset.')
    }

    const manifest = asset.tileManifest as TileManifest | null
    if (!manifest) throw new AppError(404, 'not_found', 'This asset is not tiled.')

    const c = Number(col)
    const r = Number(row)
    if (
      !Number.isInteger(c) ||
      !Number.isInteger(r) ||
      c < 0 ||
      r < 0 ||
      c >= manifest.cols ||
      r >= manifest.rows
    ) {
      throw new AppError(404, 'not_found', 'Tile out of range.')
    }

    const path = `${tileDirPath(asset.sha256)}/${c}_${r}.webp`
    if (!existsSync(path)) throw new AppError(404, 'not_found', 'Tile file is missing.')
    return sendFile(reply, path, true)
  })

  app.delete('/assets/:id', { preHandler: requireGm }, async (request, reply) => {
    const { id } = request.params as { id: string }
    assetRow(id)

    db.transaction((tx) => {
      // Detach from scenes/tokens before deleting; files are content-addressed
      // and shared, so they are left for a later garbage-collection pass.
      tx.update(scenes)
        .set({ mapAssetId: null, updatedAt: Date.now() })
        .where(eq(scenes.mapAssetId, id))
        .run()
      tx.delete(assets).where(eq(assets.id, id)).run()
    })

    reply.code(204)
  })
}
