import { createHash } from 'node:crypto'
import { newId, randomCode, type InviteInfo } from '@vtt/shared'
import { eq, sql } from 'drizzle-orm'
import { db } from '../db/client'
import { invites } from '../db/schema'
import { env } from '../env'
import { open, seal } from '../lib/secretbox'
import { AppError } from '../http/errors'

export type InviteRow = typeof invites.$inferSelect
export type InviteState = 'ok' | 'expired' | 'revoked' | 'full'

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex')

export function inviteUrl(code: string): string {
  return `${env.appUrl.replace(/\/+$/, '')}/j/${encodeURIComponent(code)}`
}

export function createInvite(
  sessionId: string,
  options: { ttlHours: number; maxUses: number },
): { code: string; row: InviteRow } {
  const code = randomCode(16)
  const now = Date.now()
  const row: InviteRow = {
    id: newId('inv'),
    sessionId,
    tokenHash: sha256(code),
    codeCipher: seal(code),
    expiresAt: now + options.ttlHours * 3_600_000,
    uses: 0,
    maxUses: options.maxUses,
    revokedAt: null,
    createdAt: now,
  }
  db.insert(invites).values(row).run()
  return { code, row }
}

export function findInvite(code: string): InviteRow | undefined {
  return db
    .select()
    .from(invites)
    .where(eq(invites.tokenHash, sha256(code)))
    .get()
}

export function inviteState(row: InviteRow, now = Date.now()): InviteState {
  if (row.revokedAt !== null) return 'revoked'
  if (row.expiresAt < now) return 'expired'
  if (row.uses >= row.maxUses) return 'full'
  return 'ok'
}

export function inviteCode(row: InviteRow): string | null {
  return row.codeCipher ? open(row.codeCipher) : null
}

export function toInviteInfo(row: InviteRow): InviteInfo {
  const code = inviteCode(row) ?? ''
  return {
    id: row.id,
    code,
    url: code ? inviteUrl(code) : '',
    expiresAt: row.expiresAt,
    uses: row.uses,
    maxUses: row.maxUses,
    revokedAt: row.revokedAt,
  }
}

export function assertInviteUsable(row: InviteRow): void {
  const state = inviteState(row)
  if (state === 'ok') return

  if (state === 'expired') {
    throw new AppError(410, 'invite_expired', 'This invite link has expired.')
  }
  if (state === 'revoked') {
    throw new AppError(410, 'invite_revoked', 'This invite link was revoked by the GM.')
  }
  throw new AppError(410, 'invite_full', 'This invite link has reached its usage limit.')
}

export function consumeInvite(inviteId: string): void {
  db.update(invites)
    .set({ uses: sql`${invites.uses} + 1` })
    .where(eq(invites.id, inviteId))
    .run()
}
