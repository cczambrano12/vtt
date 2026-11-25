import type { Member, RollResult } from '@vtt/shared'
import { useEffect, useState } from 'react'
import { useDice } from '../dice/state'
import { RollLine } from './DiceTray'

const CARD_MS = 6000

/**
 * Result cards for everyone: a roll pops up when its dice land and fades
 * after a few seconds. Rolls from history (snapshot) never pop.
 */
export function DiceCards({
  rolls,
  members,
}: {
  rolls: RollResult[]
  members: Record<string, Member>
}) {
  const revealed = useDice((state) => state.revealed)
  const [now, setNow] = useState(() => Date.now())

  const live = rolls.filter((roll) => {
    const at = revealed[roll.id]
    return at !== undefined && at > 1 && now - at < CARD_MS
  })

  useEffect(() => {
    if (live.length === 0) return
    const timer = setInterval(() => setNow(Date.now()), 500)
    return () => clearInterval(timer)
  }, [live.length])

  // A new reveal should show immediately, not on the next tick.
  useEffect(() => setNow(Date.now()), [revealed])

  if (live.length === 0) return null
  return (
    <div className="dice-cards" aria-live="polite" data-testid="dice-cards">
      {live.slice(-3).map((roll) => (
        <div key={roll.id} className="dice-card" data-testid="dice-card">
          <RollLine roll={roll} members={members} revealed />
        </div>
      ))}
    </div>
  )
}
