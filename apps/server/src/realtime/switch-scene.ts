import { Combat, type Scene } from '@vtt/shared'
import { and, eq, isNull } from 'drizzle-orm'
import { db } from '../db/client'
import { toScene } from '../db/mappers'
import { members, scenes, sessions, tokens } from '../db/schema'
import { spawnPlayerToken } from './player-token'
import { publishReload } from './registry'
import { parseSessionState } from './room'

/**
 * Moves a live table to another scene. Seats, invites, chat, rolls and the
 * shown handout stay; tokens belong to their scene, so a player gets a fresh
 * one the first time they see it and finds it as they left it after that.
 * Combat is between those tokens, so it waits in its scene too.
 */
export function switchScene(sessionId: string, sceneId: string): Scene {
  const scene = db.transaction((tx) => {
    const session = tx.select().from(sessions).where(eq(sessions.id, sessionId)).get()
    const row = tx.select().from(scenes).where(eq(scenes.id, sceneId)).get()
    if (!session || !row) throw new Error('switchScene: unknown session or scene')
    const target = toScene(row)
    if (session.sceneId === sceneId) return target

    const players = tx
      .select()
      .from(members)
      .where(
        and(eq(members.sessionId, sessionId), eq(members.role, 'player'), isNull(members.bannedAt)),
      )
      .all()
    const state = parseSessionState(session.state)
    const before = session.sceneStates[sceneId]
    const combat = Combat.safeParse(before?.combat)
    tx.update(sessions)
      .set({
        sceneId,
        rev: session.rev + 1,
        state: { ...state, combat: combat.success ? combat.data : null },
        sceneStates: {
          ...session.sceneStates,
          [session.sceneId]: { combat: state.combat, seated: players.map((player) => player.id) },
        },
      })
      .where(eq(sessions.id, sessionId))
      .run()

    const owners = new Set(
      tx
        .select({ owner: tokens.ownerMemberId })
        .from(tokens)
        .where(eq(tokens.sceneId, sceneId))
        .all()
        .map((token) => token.owner),
    )
    // Someone who was here before and has no token any more lost it: the GM
    // deleted it or gave it away, and that stays so.
    const seated = new Set(before?.seated)
    for (const player of players) {
      if (!owners.has(player.id) && !seated.has(player.id)) {
        spawnPlayerToken(sessionId, target, player)
      }
    }
    return target
  })
  publishReload(sessionId)
  return scene
}
