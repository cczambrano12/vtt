import type { TurnResponse } from '@vtt/shared'
import type { FastifyPluginAsync } from 'fastify'
import { memberTokenFromHeader, verifyMemberToken } from '../auth/member'
import { resolveGm } from '../auth/session'
import { eq } from 'drizzle-orm'
import { db } from '../db/client'
import { members } from '../db/schema'
import { env } from '../env'
import { turnCredentials } from '../lib/turn-credentials'
import { AppError } from './errors'

/**
 * ICE servers for screen share: the configured STUN servers for everyone, plus
 * short-lived, per-member TURN credentials when a TURN server is configured
 * (`enabled`). The TURN secret never reaches the browser.
 */
export const turnRoutes: FastifyPluginAsync = async (app) => {
  app.get('/turn', async (request) => {
    const stun = env.stunUrls.length > 0 ? [{ urls: env.stunUrls }] : []
    if (!env.turnHost || !env.turnSecret) {
      const stunOnly: TurnResponse = { enabled: false, ttl: 0, iceServers: stun }
      return stunOnly
    }

    const gm = resolveGm(request)
    const token = verifyMemberToken(memberTokenFromHeader(request.headers['x-member-token']) ?? '')
    if (!gm && !token) {
      throw new AppError(401, 'unauthorized', 'Join a session first.')
    }

    if (!gm && token) {
      // A kicked seat keeps a valid signature; it must not keep relay access.
      const member = db.select().from(members).where(eq(members.id, token.memberId)).get()
      if (!member || member.bannedAt !== null) {
        throw new AppError(403, 'banned', 'Your seat is no longer at this table.')
      }
    }

    const identity = gm ? `gm_${gm.id}` : (token?.memberId ?? 'anon')
    const { username, credential } = turnCredentials(env.turnSecret, identity, env.turnTtl)

    const response: TurnResponse = {
      enabled: true,
      ttl: env.turnTtl,
      iceServers: [
        ...stun,
        { urls: [`stun:${env.turnHost}:3478`] },
        {
          urls: [
            `turn:${env.turnHost}:3478?transport=udp`,
            `turn:${env.turnHost}:3478?transport=tcp`,
            `turns:${env.turnHost}:5349?transport=tcp`,
          ],
          username,
          credential,
        },
      ],
    }

    return response
  })
}
