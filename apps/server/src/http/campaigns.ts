import {
  CampaignInput,
  CampaignPatch,
  newId,
  type CampaignDetail,
  type CampaignSummary,
} from '@vtt/shared'
import { and, asc, desc, eq, sql } from 'drizzle-orm'
import type { FastifyPluginAsync } from 'fastify'
import { requireGm } from '../auth/session'
import { toInviteInfo } from '../auth/invite'
import { db } from '../db/client'
import { toAsset, toCampaign, toScene, toSession } from '../db/mappers'
import { assets, campaigns, invites, scenes, sessions } from '../db/schema'
import { AppError } from './errors'

type CampaignRow = typeof campaigns.$inferSelect

function sceneCount(campaignId: string): number {
  return (
    db
      .select({ value: sql<number>`count(*)` })
      .from(scenes)
      .where(eq(scenes.campaignId, campaignId))
      .get()?.value ?? 0
  )
}

export function toSummary(row: CampaignRow): CampaignSummary {
  return { ...toCampaign(row), sceneCount: sceneCount(row.id) }
}

export function buildDetail(row: CampaignRow): CampaignDetail {
  const sceneRows = db
    .select()
    .from(scenes)
    .where(eq(scenes.campaignId, row.id))
    .orderBy(asc(scenes.sort), asc(scenes.createdAt))
    .all()

  const assetRows = db
    .select()
    .from(assets)
    .where(eq(assets.campaignId, row.id))
    .orderBy(desc(assets.createdAt))
    .all()

  const live = db
    .select()
    .from(sessions)
    .where(and(eq(sessions.campaignId, row.id), eq(sessions.status, 'live')))
    .orderBy(desc(sessions.createdAt))
    .limit(1)
    .get()

  const inviteRows = live
    ? db
        .select()
        .from(invites)
        .where(eq(invites.sessionId, live.id))
        .orderBy(desc(invites.createdAt))
        .all()
    : []

  return {
    campaign: { ...toCampaign(row), sceneCount: sceneRows.length },
    scenes: sceneRows.map(toScene),
    assets: assetRows.map(toAsset),
    liveSession: live ? { session: toSession(live), invites: inviteRows.map(toInviteInfo) } : null,
  }
}

export const campaignRoutes: FastifyPluginAsync = async (app) => {
  app.get('/campaigns', { preHandler: requireGm }, async () => {
    const rows = db.select().from(campaigns).orderBy(desc(campaigns.createdAt)).all()
    return { campaigns: rows.map(toSummary) }
  })

  app.get('/campaigns/:id', { preHandler: requireGm }, async (request) => {
    const { id } = request.params as { id: string }
    const row = db.select().from(campaigns).where(eq(campaigns.id, id)).get()
    if (!row) throw new AppError(404, 'not_found', 'Campaign not found.')
    return buildDetail(row)
  })

  app.post('/campaigns', { preHandler: requireGm }, async (request, reply) => {
    const input = CampaignInput.parse(request.body)
    const now = Date.now()
    const campaignId = newId('cmp')
    const sceneId = newId('scn')

    db.transaction((tx) => {
      tx.insert(campaigns)
        .values({
          id: campaignId,
          name: input.name,
          description: input.description,
          systemId: 'shadowdark',
          createdAt: now,
        })
        .run()

      tx.insert(scenes)
        .values({
          id: sceneId,
          campaignId,
          name: 'Scene 1',
          sort: 0,
          gridType: 'square',
          gridSize: 100,
          offsetX: 0,
          offsetY: 0,
          width: 3000,
          height: 2000,
          ambientLight: 0,
          createdAt: now,
          updatedAt: now,
        })
        .run()
    })

    reply.code(201)
    return buildDetail({
      id: campaignId,
      name: input.name,
      description: input.description,
      systemId: 'shadowdark',
      createdAt: now,
    })
  })

  app.patch('/campaigns/:id', { preHandler: requireGm }, async (request) => {
    const { id } = request.params as { id: string }
    const input = CampaignPatch.parse(request.body)
    const row = db.select().from(campaigns).where(eq(campaigns.id, id)).get()
    if (!row) throw new AppError(404, 'not_found', 'Campaign not found.')

    if (Object.keys(input).length > 0) {
      db.update(campaigns).set(input).where(eq(campaigns.id, id)).run()
    }
    return { campaign: toSummary({ ...row, ...input }) }
  })

  app.delete('/campaigns/:id', { preHandler: requireGm }, async (request, reply) => {
    const { id } = request.params as { id: string }
    db.delete(campaigns).where(eq(campaigns.id, id)).run()
    reply.code(204)
  })
}
