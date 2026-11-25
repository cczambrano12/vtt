import type { IncomingMessage } from 'node:http'
import { verifyMemberToken } from '../auth/member'
import { SESSION_COOKIE, resolveGmFromToken } from '../auth/session'
import { db } from '../db/client'
import { members, sessions } from '../db/schema'
import { eq } from 'drizzle-orm'
import { z } from 'zod'

/**
 * Who is behind a socket. GM sockets are authenticated by the httpOnly cookie;
 * player sockets by the signed member token issued at join time.
 */
export type SocketIdentity = {
  role: 'gm' | 'player'
  sessionId: string
  /** GM user id, or null for players. */
  userId: string | null
  /** Member row for players; null for the GM until the seat row is ensured. */
  memberId: string | null
  displayName: string
}

export class SocketAuthError extends Error {
  constructor(
    readonly code: 'unauthorized' | 'not_found' | 'session_ended' | 'invalid' | 'banned',
    message: string,
  ) {
    super(message)
    this.name = 'SocketAuthError'
  }
}

const AuthPayload = z.object({
  token: z.string().min(1).max(4096).optional(),
  sessionId: z.string().min(1).max(120).optional(),
})

function cookieValue(header: string | undefined, name: string): string | null {
  if (!header) return null
  for (const part of header.split(';')) {
    const index = part.indexOf('=')
    if (index === -1) continue
    if (part.slice(0, index).trim() !== name) continue
    try {
      return decodeURIComponent(part.slice(index + 1).trim())
    } catch {
      return part.slice(index + 1).trim()
    }
  }
  return null
}

function requireLiveSession(sessionId: string) {
  const session = db.select().from(sessions).where(eq(sessions.id, sessionId)).get()
  if (!session) throw new SocketAuthError('not_found', 'That table does not exist.')
  if (session.status !== 'live') {
    throw new SocketAuthError('session_ended', 'The GM has ended this session.')
  }
  return session
}

export function resolveSocketIdentity(request: IncomingMessage, auth: unknown): SocketIdentity {
  const parsed = AuthPayload.safeParse(auth ?? {})
  if (!parsed.success) {
    throw new SocketAuthError('invalid', 'Malformed socket credentials.')
  }
  const { token, sessionId } = parsed.data

  // A member token always wins: the GM may have the GM cookie set in the same
  // browser while testing a player link in another tab.
  if (token) {
    const claims = verifyMemberToken(token)
    if (!claims) throw new SocketAuthError('unauthorized', 'Your seat token is invalid or expired.')
    requireLiveSession(claims.sessionId)

    const member = db.select().from(members).where(eq(members.id, claims.memberId)).get()
    if (!member || member.sessionId !== claims.sessionId) {
      throw new SocketAuthError('unauthorized', 'Your seat is no longer at this table.')
    }
    if (member.bannedAt !== null) {
      throw new SocketAuthError('banned', 'The GM removed you from this table.')
    }

    return {
      role: member.role === 'gm' ? 'gm' : 'player',
      sessionId: member.sessionId,
      userId: member.userId,
      memberId: member.id,
      displayName: member.displayName,
    }
  }

  const cookieToken = cookieValue(request.headers.cookie, SESSION_COOKIE)
  if (!cookieToken) throw new SocketAuthError('unauthorized', 'GM login required.')
  const gm = resolveGmFromToken(cookieToken)
  if (!gm) throw new SocketAuthError('unauthorized', 'GM login required.')
  if (!sessionId) throw new SocketAuthError('invalid', 'Which table are you opening?')

  requireLiveSession(sessionId)
  return {
    role: 'gm',
    sessionId,
    userId: gm.id,
    memberId: null,
    displayName: gm.name,
  }
}
