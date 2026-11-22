import { createHmac } from 'node:crypto'
import type { TurnResponse } from '@vtt/shared'
import type { FastifyPluginAsync } from 'fastify'
import { memberTokenFromHeader, verifyMemberToken } from '../auth/member'
import { resolveGm } from '../auth/session'
import { env } from '../env'
import { AppError } from './errors'

/**
 * TURN REST API credentials (coturn `use-auth-secret`):
 *   username   = "<unixExpiry>:<identity>"
 *   credential = base64(HMAC-SHA1(static-auth-secret, username))
 * Short-lived, per-member, and the secret never reaches the browser.
 */
export const turnRoutes: FastifyPluginAsync = async (app) => {
  app.get('/turn', async (request) => {
    if (!env.turnHost || !env.turnSecret) {
      const disabled: TurnResponse = { enabled: false, ttl: 0, iceServers: [] }
      return disabled
    }

    const gm = resolveGm(request)
    const token = verifyMemberToken(memberTokenFromHeader(request.headers['x-member-token']) ?? '')
    if (!gm && !token) {
      throw new AppError(401, 'unauthorized', 'Join a session first.')
    }

    const identity = gm ? `gm_${gm.id}` : (token?.memberId ?? 'anon')
    const expiry = Math.floor(Date.now() / 1000) + env.turnTtl
    const username = `${expiry}:${identity}`
    const credential = createHmac('sha1', env.turnSecret).update(username).digest('base64')

    const response: TurnResponse = {
      enabled: true,
      ttl: env.turnTtl,
      iceServers: [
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
