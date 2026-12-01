import {
  CreateInviteInput,
  CreateSessionInput,
  SwitchSceneInput,
  newId,
  type SessionCreated,
  type SessionDetail,
} from '@vtt/shared'
import { and, desc, eq } from 'drizzle-orm'
import type { FastifyPluginAsync } from 'fastify'
import { createInvite, toInviteInfo } from '../auth/invite'
import { requireGm } from '../auth/session'
import { db } from '../db/client'
import { toScene, toSession } from '../db/mappers'
import { campaigns, invites, scenes, sessions } from '../db/schema'
import { closeSessionRoom } from '../realtime/registry'
import { switchScene } from '../realtime/switch-scene'
import { AppError } from './errors'

type SessionRow = typeof sessions.$inferSelect

function liveSessionRow(sessionId: string): SessionRow {
  const row = db.select().from(sessions).where(eq(sessions.id, sessionId)).get()
  if (!row) throw new AppError(404, 'not_found', 'Session not found.')
  return row
}

export const sessionRoutes: FastifyPluginAsync = async (app) => {
  app.post('/campaigns/:id/sessions', { preHandler: requireGm }, async (request, reply) => {
    const { id: campaignId } = request.params as { id: string }
    const input = CreateSessionInput.parse(request.body ?? {})

    const campaign = db.select().from(campaigns).where(eq(campaigns.id, campaignId)).get()
    if (!campaign) throw new AppError(404, 'not_found', 'Campaign not found.')

    const scene = db.select().from(scenes).where(eq(scenes.id, input.sceneId)).get()
    if (!scene || scene.campaignId !== campaignId) {
      throw new AppError(400, 'invalid_scene', 'That scene does not belong to this campaign.')
    }

    const now = Date.now()
    const sessionId = newId('ses')

    const previousLive = db
      .select({ id: sessions.id })
      .from(sessions)
      .where(and(eq(sessions.campaignId, campaignId), eq(sessions.status, 'live')))
      .all()

    db.transaction((tx) => {
      // One live table per campaign keeps join links unambiguous.
      tx.update(sessions)
        .set({ status: 'ended', endedAt: now })
        .where(and(eq(sessions.campaignId, campaignId), eq(sessions.status, 'live')))
        .run()

      tx.insert(sessions)
        .values({
          id: sessionId,
          campaignId,
          sceneId: scene.id,
          status: 'live',
          rev: 0,
          createdAt: now,
          endedAt: null,
        })
        .run()
    })

    for (const old of previousLive) {
      closeSessionRoom(old.id, 'The GM started a new session.')
    }

    const { row } = createInvite(sessionId, {
      ttlHours: input.ttlHours,
      maxUses: input.maxUses,
    })

    const created: SessionCreated = {
      session: toSession({
        id: sessionId,
        campaignId,
        sceneId: scene.id,
        state: {},
        sceneStates: {},
        status: 'live',
        rev: 0,
        createdAt: now,
        endedAt: null,
      }),
      invite: toInviteInfo(row),
    }

    reply.code(201)
    return created
  })

  app.get('/sessions/:id', { preHandler: requireGm }, async (request) => {
    const { id } = request.params as { id: string }
    const row = liveSessionRow(id)

    const campaign = db.select().from(campaigns).where(eq(campaigns.id, row.campaignId)).get()
    const scene = db.select().from(scenes).where(eq(scenes.id, row.sceneId)).get()
    if (!campaign || !scene) throw new AppError(404, 'not_found', 'Session is orphaned.')

    const inviteRows = db
      .select()
      .from(invites)
      .where(eq(invites.sessionId, id))
      .orderBy(desc(invites.createdAt))
      .all()

    const detail: SessionDetail = {
      session: toSession(row),
      campaign: { id: campaign.id, name: campaign.name },
      scene: toScene(scene),
      invites: inviteRows.map(toInviteInfo),
    }
    return detail
  })

  app.post('/sessions/:id/invites', { preHandler: requireGm }, async (request, reply) => {
    const { id } = request.params as { id: string }
    const input = CreateInviteInput.parse(request.body ?? {})
    const row = liveSessionRow(id)
    if (row.status !== 'live') throw new AppError(409, 'session_ended', 'This session has ended.')

    const { row: invite } = createInvite(id, {
      ttlHours: input.ttlHours,
      maxUses: input.maxUses,
    })

    reply.code(201)
    return { invite: toInviteInfo(invite) }
  })

  app.post('/sessions/:id/scene', { preHandler: requireGm }, async (request) => {
    const { id } = request.params as { id: string }
    const input = SwitchSceneInput.parse(request.body ?? {})
    const row = liveSessionRow(id)
    if (row.status !== 'live') throw new AppError(409, 'session_ended', 'This session has ended.')
    const scene = db.select().from(scenes).where(eq(scenes.id, input.sceneId)).get()
    if (!scene || scene.campaignId !== row.campaignId) {
      throw new AppError(400, 'invalid_scene', 'That scene does not belong to this campaign.')
    }
    switchScene(id, scene.id)
    return { session: toSession(liveSessionRow(id)) }
  })

  app.post('/sessions/:id/end', { preHandler: requireGm }, async (request) => {
    const { id } = request.params as { id: string }
    liveSessionRow(id)
    db.update(sessions)
      .set({ status: 'ended', endedAt: Date.now() })
      .where(eq(sessions.id, id))
      .run()

    closeSessionRoom(id, 'The GM ended the session.')

    const updated = liveSessionRow(id)
    return { session: toSession(updated) }
  })

  app.post('/invites/:id/revoke', { preHandler: requireGm }, async (request) => {
    const { id } = request.params as { id: string }
    const row = db.select().from(invites).where(eq(invites.id, id)).get()
    if (!row) throw new AppError(404, 'not_found', 'Invite not found.')

    if (row.revokedAt === null) {
      db.update(invites).set({ revokedAt: Date.now() }).where(eq(invites.id, id)).run()
    }

    const updated = db.select().from(invites).where(eq(invites.id, id)).get()
    if (!updated) throw new AppError(404, 'not_found', 'Invite not found.')
    return { invite: toInviteInfo(updated) }
  })
}
