import { createHash, randomBytes } from 'node:crypto'
import { eq } from 'drizzle-orm'
import type { FastifyReply, FastifyRequest } from 'fastify'
import { db } from '../db/client'
import { authSessions, users } from '../db/schema'
import { env } from '../env'
import { AppError } from '../http/errors'

export const SESSION_COOKIE = 'vtt_session'
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000

const hashToken = (token: string) => createHash('sha256').update(token).digest('hex')

declare module 'fastify' {
  interface FastifyRequest {
    gm?: { id: string; name: string }
  }
}

export function createAuthSession(userId: string): string {
  const token = randomBytes(32).toString('base64url')
  const now = Date.now()
  db.insert(authSessions)
    .values({
      id: hashToken(token),
      userId,
      createdAt: now,
      expiresAt: now + SESSION_TTL_MS,
      lastSeen: now,
    })
    .run()
  return token
}

export function setSessionCookie(reply: FastifyReply, token: string): void {
  reply.setCookie(SESSION_COOKIE, token, {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    // Secure whenever the public URL is HTTPS, i.e. behind the Cloudflare tunnel. A plain-HTTP
    // production run (the E2E suite, a LAN-only table) still gets its cookie.
    secure: env.publicHttps,
    maxAge: Math.floor(SESSION_TTL_MS / 1000),
  })
}

export function clearSessionCookie(reply: FastifyReply): void {
  reply.clearCookie(SESSION_COOKIE, { path: '/' })
}

export function resolveGm(request: FastifyRequest): { id: string; name: string } | null {
  const token = request.cookies[SESSION_COOKIE]
  if (!token) return null
  return resolveGmFromToken(token)
}

/** Resolves a GM from a raw cookie token — shared by HTTP and the socket handshake. */
export function resolveGmFromToken(token: string): { id: string; name: string } | null {
  const row = db
    .select({
      id: users.id,
      name: users.name,
      expiresAt: authSessions.expiresAt,
    })
    .from(authSessions)
    .innerJoin(users, eq(users.id, authSessions.userId))
    .where(eq(authSessions.id, hashToken(token)))
    .get()

  if (!row) return null

  if (row.expiresAt < Date.now()) {
    db.delete(authSessions)
      .where(eq(authSessions.id, hashToken(token)))
      .run()
    return null
  }

  return { id: row.id, name: row.name }
}

export function destroyAuthSession(request: FastifyRequest): void {
  const token = request.cookies[SESSION_COOKIE]
  if (!token) return
  db.delete(authSessions)
    .where(eq(authSessions.id, hashToken(token)))
    .run()
}

export async function requireGm(request: FastifyRequest): Promise<void> {
  const gm = resolveGm(request)
  if (!gm) throw new AppError(401, 'unauthorized', 'GM login required.')
  request.gm = gm
}
