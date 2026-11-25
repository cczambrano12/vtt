import { createHash } from 'node:crypto'
import { newId } from '@vtt/shared'
import { and, eq, isNull } from 'drizzle-orm'
import { db } from '../db/client'
import { recoveryCodes, users } from '../db/schema'
import { open } from '../lib/secretbox'
import { base32Decode, verifyTotp } from '../lib/totp'

type UserRow = typeof users.$inferSelect

export const hashRecovery = (code: string) =>
  createHash('sha256').update(code.trim().toLowerCase()).digest('hex')

export function storeRecoveryCodes(userId: string, codes: string[]): void {
  db.transaction((tx) => {
    tx.delete(recoveryCodes).where(eq(recoveryCodes.userId, userId)).run()
    for (const code of codes) {
      tx.insert(recoveryCodes)
        .values({ id: newId('rec'), userId, codeHash: hashRecovery(code), createdAt: Date.now() })
        .run()
    }
  })
}

export const recoveryCodesLeft = (userId: string): number =>
  db
    .select()
    .from(recoveryCodes)
    .where(and(eq(recoveryCodes.userId, userId), isNull(recoveryCodes.usedAt)))
    .all().length

/**
 * Checks a TOTP code for a user with two-factor on and records the step, so
 * the same code cannot be used twice. Returns false for a wrong or replayed code.
 */
export function acceptTotp(user: UserRow, code: string, nowMs = Date.now()): boolean {
  if (!user.totpSecret) return false
  const secret = open(user.totpSecret)
  if (!secret) return false
  const step = verifyTotp(base32Decode(secret), code.trim(), nowMs / 1000, user.totpLastStep)
  if (step === null) return false
  db.update(users).set({ totpLastStep: step }).where(eq(users.id, user.id)).run()
  return true
}

/** Uses up one recovery code; false if it is unknown or already used. */
export function acceptRecoveryCode(user: UserRow, code: string): boolean {
  const row = db
    .select()
    .from(recoveryCodes)
    .where(
      and(
        eq(recoveryCodes.userId, user.id),
        eq(recoveryCodes.codeHash, hashRecovery(code)),
        isNull(recoveryCodes.usedAt),
      ),
    )
    .get()
  if (!row) return false
  db.update(recoveryCodes).set({ usedAt: Date.now() }).where(eq(recoveryCodes.id, row.id)).run()
  return true
}
