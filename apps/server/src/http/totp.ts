import { eq } from 'drizzle-orm'
import type { FastifyPluginAsync } from 'fastify'
import { z } from 'zod'
import { verifyPassword } from '../auth/password'
import { acceptTotp, recoveryCodesLeft, storeRecoveryCodes } from '../auth/second-factor'
import { requireGm, resolveGm } from '../auth/session'
import { db } from '../db/client'
import { recoveryCodes, users } from '../db/schema'
import { env } from '../env'
import { open, seal } from '../lib/secretbox'
import {
  base32Decode,
  base32Encode,
  newRecoveryCodes,
  newTotpSecret,
  otpauthUrl,
  verifyTotp,
} from '../lib/totp'
import { AppError } from './errors'

const Password = z.object({ password: z.string().min(1).max(200) })
const Code = z.object({ code: z.string().regex(/^\d{6}$/, 'Enter the 6-digit code.') })

/**
 * Two-factor sign-in for the GM (TOTP). Enrolment is two steps: setup hands
 * out a secret (after the password is confirmed), enable proves the
 * authenticator has it by accepting a first code, and only then does login
 * start asking for codes. Recovery codes are shown once, stored hashed.
 */
export const totpRoutes: FastifyPluginAsync = async (app) => {
  const limited = { config: { rateLimit: { max: env.isTest ? 100 : 10, timeWindow: '1 minute' } } }

  const currentUser = (request: Parameters<typeof resolveGm>[0]) => {
    const gm = resolveGm(request)
    const user = gm ? db.select().from(users).where(eq(users.id, gm.id)).get() : undefined
    if (!user) throw new AppError(401, 'unauthorized', 'Sign in first.')
    return user
  }

  app.get('/auth/totp', { preHandler: requireGm }, async (request) => {
    const user = currentUser(request)
    return {
      enabled: user.totpSecret !== null,
      recoveryCodesLeft: user.totpSecret ? recoveryCodesLeft(user.id) : 0,
    }
  })

  app.post('/auth/totp/setup', { preHandler: requireGm, ...limited }, async (request) => {
    const user = currentUser(request)
    const { password } = Password.parse(request.body)
    if (!verifyPassword(password, user.passwordHash)) {
      throw new AppError(401, 'invalid_credentials', 'Incorrect password.')
    }
    if (user.totpSecret) {
      throw new AppError(409, 'totp_enabled', 'Two-factor sign-in is already on.')
    }
    const secret = base32Encode(newTotpSecret())
    db.update(users)
      .set({ totpPending: seal(secret) })
      .where(eq(users.id, user.id))
      .run()
    return {
      secret: secret.match(/.{1,4}/g)!.join(' '),
      otpauthUrl: otpauthUrl(base32Decode(secret), user.name),
    }
  })

  app.post('/auth/totp/enable', { preHandler: requireGm, ...limited }, async (request) => {
    const user = currentUser(request)
    const { code } = Code.parse(request.body)
    const pending = user.totpPending ? open(user.totpPending) : null
    if (!pending) throw new AppError(409, 'no_setup', 'Start the setup again.')
    const step = verifyTotp(base32Decode(pending), code, Date.now() / 1000)
    if (step === null) {
      throw new AppError(
        401,
        'invalid_totp',
        'That code does not match. Check the time on your phone.',
      )
    }
    db.update(users)
      .set({ totpSecret: user.totpPending, totpPending: null, totpLastStep: step })
      .where(eq(users.id, user.id))
      .run()
    const codes = newRecoveryCodes()
    storeRecoveryCodes(user.id, codes)
    return { enabled: true, recoveryCodes: codes }
  })

  app.post('/auth/totp/disable', { preHandler: requireGm, ...limited }, async (request) => {
    const user = currentUser(request)
    const { password } = Password.parse(request.body)
    const { code } = Code.parse(request.body)
    if (!verifyPassword(password, user.passwordHash)) {
      throw new AppError(401, 'invalid_credentials', 'Incorrect password.')
    }
    if (!acceptTotp(user, code)) {
      throw new AppError(401, 'invalid_totp', 'That code does not match.')
    }
    db.transaction((tx) => {
      tx.update(users)
        .set({ totpSecret: null, totpPending: null, totpLastStep: null })
        .where(eq(users.id, user.id))
        .run()
      tx.delete(recoveryCodes).where(eq(recoveryCodes.userId, user.id)).run()
    })
    return { enabled: false }
  })
}
