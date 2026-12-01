import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { FloorRings, Light, newId, Scene, Token, Wall } from '@vtt/shared'
import { eq } from 'drizzle-orm'
import type { FastifyPluginAsync } from 'fastify'
import { z } from 'zod'
import { requireGm } from '../auth/session'
import { db } from '../db/client'
import { toCampaign, toLight, toScene, toToken, toWall } from '../db/mappers'
import { assets, campaigns, drawings, fogs, lights, scenes, tokens, walls } from '../db/schema'
import { env } from '../env'
import { readZip, writeZip, ZipError, type ZipEntry } from '../lib/zip'
import {
  assetFilePath,
  previewFilePath,
  thumbFilePath,
  tileDirPath,
  writeAtomic,
  type TileManifest,
} from '../storage/files'
import { AppError } from './errors'

/**
 * Campaign export/import (doc 03 §8): one ZIP with `campaign.json` and the
 * content-addressed files every asset needs (original, preview, thumbnail,
 * tiles). Sessions, members, rolls and chat are table history, not campaign
 * content, and stay behind. Import gives every row a fresh id, so the same
 * archive can be imported twice next to itself.
 */

const FORMAT = 'vtt-campaign'
const VERSION = 1
const MAX_IMPORT_BYTES = 500 * 1024 * 1024

const ExportedAsset = z.object({
  id: z.string(),
  kind: z.enum(['map', 'token', 'handout']),
  originalName: z.string().max(200),
  mime: z.string().max(60),
  bytes: z.number().int().nonnegative(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  width: z.number().int().nonnegative(),
  height: z.number().int().nonnegative(),
  thumb: z.boolean(),
  preview: z.boolean(),
  tileManifest: z
    .object({
      tileSize: z.number().int().positive(),
      cols: z.number().int().positive().max(64),
      rows: z.number().int().positive().max(64),
      width: z.number().int().positive(),
      height: z.number().int().positive(),
    })
    .nullable(),
  createdAt: z.number().int(),
})

const CampaignFile = z.object({
  format: z.literal(FORMAT),
  version: z.literal(VERSION),
  exportedAt: z.string(),
  campaign: z.object({
    name: z.string().min(1).max(120),
    description: z.string().max(2000),
    systemId: z.string().max(40),
  }),
  assets: z.array(ExportedAsset).max(2000),
  scenes: z.array(Scene).max(500),
  tokens: z.array(Token).max(20_000),
  walls: z.array(Wall).max(50_000),
  lights: z.array(Light).max(5000),
  /** Floors of drawn scenes; archives made before map drawing have none. */
  drawings: z
    .array(z.object({ sceneId: z.string(), rings: FloorRings }))
    .max(500)
    .default([]),
  /** Erased darkness; archives made before the eraser have none. */
  fogs: z
    .array(z.object({ sceneId: z.string(), rings: FloorRings }))
    .max(500)
    .default([]),
})
type CampaignFile = z.infer<typeof CampaignFile>

/** The only names an archive may contain (no traversal, no surprises). */
const FILE_NAME =
  /^files\/(?:uploads\/([0-9a-f]{64})(?:\.preview)?\.webp|thumbs\/([0-9a-f]{64})\.webp|tiles\/([0-9a-f]{64})\/(\d{1,2})_(\d{1,2})\.webp)$/

export function exportCampaign(campaignId: string): { name: string; archive: Buffer } {
  const campaign = db.select().from(campaigns).where(eq(campaigns.id, campaignId)).get()
  if (!campaign) throw new AppError(404, 'not_found', 'Campaign not found.')
  const assetRows = db.select().from(assets).where(eq(assets.campaignId, campaignId)).all()
  const sceneRows = db.select().from(scenes).where(eq(scenes.campaignId, campaignId)).all()
  const sceneIds = new Set(sceneRows.map((scene) => scene.id))
  const inScenes = <T extends { sceneId: string }>(rows: T[]) =>
    rows.filter((row) => sceneIds.has(row.sceneId))

  const data: CampaignFile = {
    format: FORMAT,
    version: VERSION,
    exportedAt: new Date().toISOString(),
    campaign: { ...toCampaign(campaign) },
    assets: assetRows.map((row) => ({
      id: row.id,
      kind: row.kind as 'map' | 'token' | 'handout',
      originalName: row.originalName,
      mime: row.mime,
      bytes: row.bytes,
      sha256: row.sha256,
      width: row.width,
      height: row.height,
      thumb: row.thumbPath !== null,
      preview: row.previewPath !== null,
      tileManifest: (row.tileManifest as TileManifest | null) ?? null,
      createdAt: row.createdAt,
    })),
    scenes: sceneRows.map(toScene),
    tokens: inScenes(db.select().from(tokens).all()).map(toToken),
    walls: inScenes(db.select().from(walls).all()).map(toWall),
    lights: inScenes(db.select().from(lights).all()).map(toLight),
    drawings: inScenes(db.select().from(drawings).all()).map(({ sceneId, rings }) => ({
      sceneId,
      rings,
    })),
    fogs: inScenes(db.select().from(fogs).all()).map(({ sceneId, rings }) => ({ sceneId, rings })),
  }

  const entries: ZipEntry[] = [{ name: 'campaign.json', data: Buffer.from(JSON.stringify(data)) }]
  const added = new Set<string>()
  const addFile = (name: string, file: string) => {
    if (added.has(name) || !existsSync(file)) return
    added.add(name)
    entries.push({ name, data: readFileSync(file) })
  }
  for (const asset of data.assets) {
    const sha = asset.sha256
    addFile(`files/uploads/${sha}.webp`, assetFilePath(sha))
    if (asset.preview) addFile(`files/uploads/${sha}.preview.webp`, previewFilePath(sha))
    if (asset.thumb) addFile(`files/thumbs/${sha}.webp`, thumbFilePath(sha))
    if (asset.tileManifest && existsSync(tileDirPath(sha))) {
      for (const tile of readdirSync(tileDirPath(sha))) {
        addFile(`files/tiles/${sha}/${tile}`, path.join(tileDirPath(sha), tile))
      }
    }
  }
  return { name: campaign.name, archive: writeZip(entries) }
}

export function importCampaign(archive: Buffer): { campaignId: string; name: string } {
  let entries: ZipEntry[]
  try {
    entries = readZip(archive, {
      maxEntries: 20_000,
      maxEntrySize: 200 * 1024 * 1024,
      maxTotalSize: 2 * 1024 * 1024 * 1024,
    })
  } catch (error) {
    if (error instanceof ZipError) throw new AppError(400, 'invalid_archive', error.message)
    throw error
  }

  const manifest = entries.find((entry) => entry.name === 'campaign.json')
  if (!manifest) throw new AppError(400, 'invalid_archive', 'This is not a campaign export.')
  let parsed: CampaignFile
  try {
    parsed = CampaignFile.parse(JSON.parse(manifest.data.toString('utf8')))
  } catch {
    throw new AppError(400, 'invalid_archive', 'campaign.json is not a valid campaign export.')
  }

  const wanted = new Set(parsed.assets.map((asset) => asset.sha256))
  const files: { target: string; data: Buffer }[] = []
  for (const entry of entries) {
    if (entry.name === 'campaign.json') continue
    const match = FILE_NAME.exec(entry.name)
    if (!match)
      throw new AppError(400, 'invalid_archive', `Unexpected file in archive: ${entry.name}`)
    const sha = match[1] ?? match[2] ?? match[3]!
    if (!wanted.has(sha)) continue
    const relative = entry.name.slice('files/'.length)
    const [dir, ...rest] = relative.split('/')
    const base =
      dir === 'uploads' ? env.uploadsDir : dir === 'thumbs' ? env.thumbsDir : env.tilesDir
    // The original's name is its own hash: a tampered or corrupted file is refused.
    if (dir === 'uploads' && !relative.endsWith('.preview.webp')) {
      const actual = createHash('sha256').update(entry.data).digest('hex')
      if (actual !== sha) throw new AppError(400, 'invalid_archive', `${entry.name} is corrupted.`)
    }
    files.push({ target: path.join(base, ...rest), data: entry.data })
  }
  for (const asset of parsed.assets) {
    const present = files.some((file) => file.target === assetFilePath(asset.sha256))
    if (!present && !existsSync(assetFilePath(asset.sha256))) {
      throw new AppError(400, 'invalid_archive', `The file for ${asset.originalName} is missing.`)
    }
  }

  // Content-addressed: a file we already have is identical, keep it.
  for (const file of files) {
    if (!existsSync(file.target)) writeAtomic(file.target, file.data)
  }

  const taken = new Set(
    db
      .select({ name: campaigns.name })
      .from(campaigns)
      .all()
      .map((row) => row.name),
  )
  const name = taken.has(parsed.campaign.name)
    ? `${parsed.campaign.name} (imported)`.slice(0, 120)
    : parsed.campaign.name
  const campaignId = newId('cmp')
  const assetIds = new Map(parsed.assets.map((asset) => [asset.id, newId('ast')]))
  const sceneIds = new Map(parsed.scenes.map((scene) => [scene.id, newId('scn')]))
  const now = Date.now()

  db.transaction((tx) => {
    tx.insert(campaigns)
      .values({
        id: campaignId,
        name,
        description: parsed.campaign.description,
        systemId: parsed.campaign.systemId,
        createdAt: now,
      })
      .run()
    for (const asset of parsed.assets) {
      tx.insert(assets)
        .values({
          id: assetIds.get(asset.id)!,
          campaignId,
          kind: asset.kind,
          originalName: asset.originalName,
          mime: asset.mime,
          bytes: asset.bytes,
          sha256: asset.sha256,
          width: asset.width,
          height: asset.height,
          thumbPath: asset.thumb ? `${asset.sha256}.webp` : null,
          previewPath: asset.preview ? `${asset.sha256}.preview.webp` : null,
          tileManifest: asset.tileManifest,
          createdAt: asset.createdAt,
        })
        .run()
    }
    for (const scene of parsed.scenes) {
      tx.insert(scenes)
        .values({
          ...scene,
          id: sceneIds.get(scene.id)!,
          campaignId,
          mapAssetId:
            scene.mapAssetId && scene.mapKind !== 'drawn'
              ? (assetIds.get(scene.mapAssetId) ?? null)
              : null,
          gridType: scene.mapKind === 'drawn' ? 'square' : scene.gridType,
        })
        .run()
    }
    for (const drawing of parsed.drawings) {
      const sceneId = sceneIds.get(drawing.sceneId)
      if (!sceneId) continue
      tx.insert(drawings).values({ sceneId, rings: drawing.rings, updatedAt: now }).run()
    }
    for (const fog of parsed.fogs) {
      const sceneId = sceneIds.get(fog.sceneId)
      if (sceneId) tx.insert(fogs).values({ sceneId, rings: fog.rings, updatedAt: now }).run()
    }
    for (const token of parsed.tokens) {
      const sceneId = sceneIds.get(token.sceneId)
      if (!sceneId) continue
      tx.insert(tokens)
        .values({
          ...token,
          id: newId('tok'),
          sceneId,
          assetId: token.assetId ? (assetIds.get(token.assetId) ?? null) : null,
          // Seats belong to sessions on the old install.
          ownerMemberId: null,
        })
        .run()
    }
    for (const wall of parsed.walls) {
      const sceneId = sceneIds.get(wall.sceneId)
      if (sceneId)
        tx.insert(walls)
          .values({ ...wall, id: newId('wal'), sceneId })
          .run()
    }
    for (const light of parsed.lights) {
      const sceneId = sceneIds.get(light.sceneId)
      if (sceneId)
        tx.insert(lights)
          .values({ ...light, id: newId('lit'), sceneId })
          .run()
    }
  })

  return { campaignId, name }
}

const slug = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 60) || 'campaign'

export const transferRoutes: FastifyPluginAsync = async (app) => {
  app.get('/campaigns/:id/export', { preHandler: requireGm }, async (request, reply) => {
    const { id } = request.params as { id: string }
    const { name, archive } = exportCampaign(id)
    reply.header('content-type', 'application/zip')
    reply.header('content-disposition', `attachment; filename="${slug(name)}.vtt.zip"`)
    reply.header('cache-control', 'no-store')
    return archive
  })

  app.post(
    '/campaigns/import',
    { preHandler: requireGm, config: { rateLimit: { max: 5, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const file = await request.file({ limits: { fileSize: MAX_IMPORT_BYTES } })
      if (!file) throw new AppError(400, 'missing_file', 'Choose a campaign export (.zip).')
      const archive = await file.toBuffer()
      if (file.file.truncated) {
        throw new AppError(413, 'too_large', 'Campaign exports are limited to 500 MB.')
      }
      const result = importCampaign(archive)
      const campaign = db.select().from(campaigns).where(eq(campaigns.id, result.campaignId)).get()
      reply.code(201)
      return { campaign: campaign ? toCampaign(campaign) : null }
    },
  )
}
