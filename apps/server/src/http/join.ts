import { JoinInput, randomToken, type InvitePreview, type JoinResult } from '@vtt/shared'
import { and, eq, sql } from 'drizzle-orm'
import type { FastifyPluginAsync } from 'fastify'
import { assertInviteUsable, consumeInvite, findInvite, inviteState } from '../auth/invite'
import { signMemberToken } from '../auth/member'
import { db } from '../db/client'
import { toMember, toScene, toSession } from '../db/mappers'
import { campaigns, members, scenes, sessions } from '../db/schema'
import { env } from '../env'
import { spawnPlayerToken } from '../realtime/player-token'
import { AppError } from './errors'

type MemberRow = typeof members.$inferSelect

const PALETTE = [
  '#8ab4f8',
  '#f8a5c2',
  '#8fd6a0',
  '#f5c26b',
  '#c7a0f0',
  '#7fd6d0',
  '#f09a7a',
  '#b9c46a',
]

const memberCount = (sessionId: string): number =>
  db
    .select({ value: sql<number>`count(*)` })
    .from(members)
    .where(eq(members.sessionId, sessionId))
    .get()?.value ?? 0

function requireInvite(code: string) {
  const invite = findInvite(code)
  if (!invite) throw new AppError(404, 'invite_not_found', 'That invite link is not valid.')
  return invite
}

export const joinRoutes: FastifyPluginAsync = async (app) => {
  app.get(
    '/join/:code',
    {
      config: { rateLimit: { max: env.isTest ? 1000 : 30, timeWindow: '1 minute' } },
    },
    async (request) => {
      const { code } = request.params as { code: string }
      const invite = requireInvite(code)
      assertInviteUsable(invite)

      const session = db.select().from(sessions).where(eq(sessions.id, invite.sessionId)).get()
      if (!session) throw new AppError(404, 'not_found', 'Session not found.')
      if (session.status !== 'live') {
        throw new AppError(410, 'session_ended', 'This session has ended.')
      }

      const campaign = db.select().from(campaigns).where(eq(campaigns.id, session.campaignId)).get()
      const scene = db.select().from(scenes).where(eq(scenes.id, session.sceneId)).get()
      if (!campaign || !scene) throw new AppError(404, 'not_found', 'Session is orphaned.')

      const preview: InvitePreview = {
        campaignName: campaign.name,
        sceneName: scene.name,
        expiresAt: invite.expiresAt,
        remainingUses: Math.max(0, invite.maxUses - invite.uses),
        full: inviteState(invite) === 'full',
      }
      return preview
    },
  )

  app.post(
    '/join/:code',
    {
      config: { rateLimit: { max: env.isTest ? 1000 : 10, timeWindow: '1 minute' } },
    },
    async (request, reply) => {
      const { code } = request.params as { code: string }
      const body = (request.body ?? {}) as Record<string, unknown>
      const input = JoinInput.parse({ ...body, code })

      const invite = requireInvite(code)
      const session = db.select().from(sessions).where(eq(sessions.id, invite.sessionId)).get()
      if (!session) throw new AppError(404, 'not_found', 'Session not found.')
      if (session.status !== 'live') {
        throw new AppError(410, 'session_ended', 'This session has ended.')
      }

      const campaign = db.select().from(campaigns).where(eq(campaigns.id, session.campaignId)).get()
      const scene = db.select().from(scenes).where(eq(scenes.id, session.sceneId)).get()
      if (!campaign || !scene) throw new AppError(404, 'not_found', 'Session is orphaned.')

      // A known browser keeps its seat regardless of invite usage. This is what
      // makes a refresh — or a reconnect the next day — a no-op.
      let member: MemberRow | undefined
      if (input.guestKey) {
        member = db
          .select()
          .from(members)
          .where(and(eq(members.sessionId, session.id), eq(members.guestKey, input.guestKey)))
          .get()
      }

      if (member?.bannedAt != null) {
        throw new AppError(403, 'banned', 'The GM removed you from this table.')
      }

      if (member) {
        const now = Date.now()
        const nextName = input.displayName ?? member.displayName
        db.update(members)
          .set({ displayName: nextName, lastSeen: now })
          .where(eq(members.id, member.id))
          .run()
        const refreshed = db.select().from(members).where(eq(members.id, member.id)).get()
        if (!refreshed) throw new AppError(500, 'internal', 'Failed to load your seat.')
        member = refreshed
        reply.header('cache-control', 'no-store')
      } else {
        assertInviteUsable(invite)
        if (!input.displayName) {
          throw new AppError(400, 'display_name_required', 'Choose a name to join the table.')
        }

        const now = Date.now()
        const id = `mem_${randomToken(10)}`
        const guestKey = input.guestKey ?? randomToken(16)

        db.transaction((tx) => {
          tx.insert(members)
            .values({
              id,
              sessionId: session.id,
              role: 'player',
              displayName: input.displayName as string,
              color: PALETTE[memberCount(session.id) % PALETTE.length] ?? PALETTE[0],
              diceTheme: 'ruby',
              guestKey,
              userId: null,
              lastSeen: now,
            })
            .run()
          consumeInvite(invite.id)
        })

        const created = db.select().from(members).where(eq(members.id, id)).get()
        if (!created) throw new AppError(500, 'internal', 'Failed to create your seat.')
        member = created
        // Only a brand-new seat: a returning browser keeps whatever the GM
        // did with its token, including deleting it.
        spawnPlayerToken(session.id, toScene(scene), created)
        reply.code(201)
      }

      const result: JoinResult = {
        session: toSession(session),
        campaign: { id: campaign.id, name: campaign.name },
        scene: toScene(scene),
        member: toMember(member),
        guestKey: member.guestKey,
        memberToken: signMemberToken(member.id, session.id),
        isGm: false,
      }
      reply.header('cache-control', 'no-store')
      return result
    },
  )
}
