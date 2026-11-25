import { sqlite } from './client'

/**
 * Boot-time housekeeping. Rolls and chat grow by a few hundred rows per
 * session; once a session ended long ago nobody reads them, and backups carry
 * them forever otherwise. Sessions, scenes and campaigns are never pruned.
 */
export function pruneOldRolls(
  retentionDays: number,
  now = Date.now(),
): { rolls: number; chat: number } {
  const cutoff = now - retentionDays * 86_400_000
  const ended = `select id from sessions where status = 'ended' and ended_at is not null and ended_at < ?`
  const rolls = sqlite.prepare(`delete from rolls where session_id in (${ended})`).run(cutoff)
  const chat = sqlite
    .prepare(`delete from chat_messages where session_id in (${ended})`)
    .run(cutoff)
  return { rolls: rolls.changes, chat: chat.changes }
}
