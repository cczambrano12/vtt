import { asc, eq } from 'drizzle-orm'
import type { FastifyPluginAsync } from 'fastify'
import { requireGm } from '../auth/session'
import { db } from '../db/client'
import { toChat, toRoll } from '../db/mappers'
import { campaigns, chatMessages, members, rolls, scenes, sessions } from '../db/schema'
import { AppError } from './errors'

const time = (ms: number) =>
  new Date(ms).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
const day = (ms: number) =>
  new Date(ms).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })

/**
 * Session recap: everything rolled and said, in order, as Markdown the GM can
 * paste into their notes. GM only: it includes whispers and secret rolls,
 * marked as such.
 */
export function buildRecap(sessionId: string): string {
  const session = db.select().from(sessions).where(eq(sessions.id, sessionId)).get()
  if (!session) throw new AppError(404, 'not_found', 'Session not found.')
  const campaign = db.select().from(campaigns).where(eq(campaigns.id, session.campaignId)).get()
  const scene = db.select().from(scenes).where(eq(scenes.id, session.sceneId)).get()
  const people = db.select().from(members).where(eq(members.sessionId, sessionId)).all()
  const names = new Map(people.map((member) => [member.id, member.displayName]))
  const who = (id: string) => names.get(id) ?? 'Someone'

  const events = [
    ...db
      .select()
      .from(rolls)
      .where(eq(rolls.sessionId, sessionId))
      .orderBy(asc(rolls.createdAt))
      .all()
      .map(toRoll)
      .map((roll) => {
        const faces = roll.dice
          .map((die) => (die.dropped ? `~~${die.face}~~` : String(die.face)))
          .join(', ')
        const modifier = roll.modifier
          ? ` ${roll.modifier > 0 ? '+' : '−'} ${Math.abs(roll.modifier)}`
          : ''
        const label = roll.label ? ` ${roll.label}:` : ''
        const secret = roll.secret ? ' _(GM only)_' : ''
        return {
          at: roll.at,
          line: `🎲 **${who(roll.memberId)}**${label} ${roll.formula} → [${faces}]${modifier} = **${roll.total}**${roll.outcome ? ` → ${roll.outcome}` : ''}${secret}`,
        }
      }),
    ...db
      .select()
      .from(chatMessages)
      .where(eq(chatMessages.sessionId, sessionId))
      .orderBy(asc(chatMessages.createdAt))
      .all()
      .map(toChat)
      .map((message) => ({
        at: message.at,
        line: `**${who(message.memberId)}**${message.whisper ? ' _(to the GM)_' : ''}: ${message.body.replaceAll('\n', ' ')}`,
      })),
  ].sort((a, b) => a.at - b.at)

  const lines = [
    `# ${campaign?.name ?? 'Session'} — ${scene?.name ?? 'scene'}`,
    '',
    `${day(session.createdAt)}, ${time(session.createdAt)}${session.endedAt ? `–${time(session.endedAt)}` : ' (still live)'}`,
    '',
    `**At the table:** ${people.map((member) => `${member.displayName}${member.role === 'gm' ? ' (GM)' : ''}`).join(', ') || 'nobody'}`,
    '',
    '## Log',
    '',
    ...(events.length
      ? events.map((event) => `- ${time(event.at)} ${event.line}`)
      : ['_Nothing was rolled or said._']),
    '',
  ]
  return lines.join('\n')
}

export const recapRoutes: FastifyPluginAsync = async (app) => {
  app.get('/sessions/:id/recap', { preHandler: requireGm }, async (request, reply) => {
    const { id } = request.params as { id: string }
    const markdown = buildRecap(id)
    reply.header('content-type', 'text/markdown; charset=utf-8')
    reply.header('content-disposition', `attachment; filename="recap-${id}.md"`)
    reply.header('cache-control', 'no-store')
    return markdown
  })
}
