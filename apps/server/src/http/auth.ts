import { LoginInput, SetupInput, newId } from '@vtt/shared'
import { sql } from 'drizzle-orm'
import type { FastifyPluginAsync } from 'fastify'
import { hashPassword, verifyPassword } from '../auth/password'
import { acceptRecoveryCode, acceptTotp } from '../auth/second-factor'
import {
  clearSessionCookie,
  createAuthSession,
  destroyAuthSession,
  resolveGm,
  setSessionCookie,
} from '../auth/session'
import { db } from '../db/client'
import { users } from '../db/schema'
import { env } from '../env'
import { AppError } from './errors'

const userCount = (): number =>
  db
    .select({ value: sql<number>`count(*)` })
    .from(users)
    .get()?.value ?? 0

export const authRoutes: FastifyPluginAsync = async (app) => {
  app.get('/auth/me', async (request) => {
    const gm = resolveGm(request)
    return {
      setupRequired: userCount() === 0,
      user: gm ? { id: gm.id, name: gm.name } : null,
    }
  })

  app.post(
    '/auth/setup',
    {
      config: { rateLimit: { max: env.isTest ? 100 : 5, timeWindow: '1 minute' } },
    },
    async (request, reply) => {
      if (userCount() > 0) {
        throw new AppError(409, 'setup_complete', 'An account already exists. Please log in.')
      }

      const input = SetupInput.parse(request.body)
      const userId = newId('usr')

      db.insert(users)
        .values({
          id: userId,
          name: input.name,
          passwordHash: hashPassword(input.password),
          createdAt: Date.now(),
        })
        .run()

      setSessionCookie(reply, createAuthSession(userId))
      reply.code(201)
      return { setupRequired: false, user: { id: userId, name: input.name } }
    },
  )

  app.post(
    '/auth/login',
    {
      config: { rateLimit: { max: env.isTest ? 100 : 5, timeWindow: '1 minute' } },
    },
    async (request, reply) => {
      const input = LoginInput.parse(request.body)
      const user = db.select().from(users).limit(1).get()

      if (!user || !verifyPassword(input.password, user.passwordHash)) {
        throw new AppError(401, 'invalid_credentials', 'Incorrect password.')
      }

      // Two-factor: the password alone is not enough. The same 5/min limit
      // applies to code guesses as to passwords.
      if (user.totpSecret) {
        if (input.recoveryCode) {
          if (!acceptRecoveryCode(user, input.recoveryCode)) {
            throw new AppError(401, 'invalid_totp', 'That recovery code is not valid or was used.')
          }
        } else if (!input.code) {
          throw new AppError(401, 'totp_required', 'Enter the code from your authenticator app.')
        } else if (!acceptTotp(user, input.code)) {
          throw new AppError(401, 'invalid_totp', 'That code does not match.')
        }
      }

      setSessionCookie(reply, createAuthSession(user.id))
      return { setupRequired: false, user: { id: user.id, name: user.name } }
    },
  )

  app.post('/auth/logout', async (request, reply) => {
    destroyAuthSession(request)
    clearSessionCookie(reply)
    return { ok: true }
  })
}
