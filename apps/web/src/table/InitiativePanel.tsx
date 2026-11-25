import type { Combat, CombatEntry, Token } from '@vtt/shared'
import { useState } from 'react'
import { sendIntent } from '../app/socket'
import { useT } from '../i18n'

/** Shadowdark modifier from an ability score (DEX 14 → +2); 0 when the token has none. */
export function abilityModifier(score: unknown): number {
  const value = Number(score)
  if (!Number.isFinite(value) || value <= 0) return 0
  // The usual table, capped at −4/+4 as in Shadowdark (1–3 → −4, 18+ → +4).
  return Math.max(-4, Math.min(4, Math.floor((value - 10) / 2)))
}

export type InitiativePanelProps = {
  combat: Combat
  tokens: Record<string, Token>
  isGm: boolean
  selfMemberId: string | null
  selectedIds: string[]
  /** The sidebar is closed: sit at the screen edge instead of beside it. */
  flush?: boolean
}

/**
 * The combat tracker. Everyone sees the order and whose turn it is; players
 * roll for their own character and end their own turn; the GM runs the rest.
 * Foes the player cannot see arrive from the server already unnamed.
 */
export function InitiativePanel({
  combat,
  tokens,
  isGm,
  selfMemberId,
  selectedIds,
  flush = false,
}: InitiativePanelProps) {
  const t = useT()
  const current = combat.entries[combat.turn]
  const owns = (entry: CombatEntry | undefined) =>
    Boolean(entry?.tokenId && tokens[entry.tokenId]?.ownerMemberId === selfMemberId && selfMemberId)
  const addable = selectedIds.filter(
    (id) => tokens[id] && !combat.entries.some((entry) => entry.tokenId === id),
  )

  return (
    <section
      className={`initiative${flush ? ' flush' : ''}`}
      aria-label={t('init.title')}
      data-testid="initiative"
    >
      <div className="initiative-head">
        <strong data-testid="initiative-round">{t('init.round', { n: combat.round })}</strong>
        <span className="spacer" />
        {isGm && (
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => sendIntent('combat:prev', {})}
            aria-label={t('init.prev')}
          >
            ‹
          </button>
        )}
        {(isGm || owns(current)) && (
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={() => sendIntent('combat:next', {})}
            data-testid="initiative-next"
          >
            {isGm ? t('init.next') : t('init.endMine')}
          </button>
        )}
      </div>

      <ol className="initiative-list">
        {combat.entries.map((entry, index) => (
          <Entry
            key={entry.id}
            entry={entry}
            current={index === combat.turn}
            mine={owns(entry)}
            isGm={isGm}
            token={entry.tokenId ? tokens[entry.tokenId] : undefined}
          />
        ))}
      </ol>

      {isGm && (
        <div className="row wrap">
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => sendIntent('combat:roll', { side: 'foes', modifier: 0 })}
            data-testid="initiative-roll-foes"
            title={t('init.foesTitle')}
          >
            {t('init.foes')}
          </button>
          {addable.length > 0 && (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => addable.forEach((tokenId) => sendIntent('combat:add', { tokenId }))}
            >
              {t('init.addSelected', { n: addable.length })}
            </button>
          )}
          <button
            type="button"
            className="btn btn-danger btn-sm"
            onClick={() => sendIntent('combat:end', {})}
            data-testid="initiative-end"
          >
            {t('init.end')}
          </button>
        </div>
      )}
    </section>
  )
}

function Entry({
  entry,
  current,
  mine,
  isGm,
  token,
}: {
  entry: CombatEntry
  current: boolean
  mine: boolean
  isGm: boolean
  token: Token | undefined
}) {
  const t = useT()
  const [editing, setEditing] = useState(false)
  const [value, setValue] = useState('')
  const modifier = abilityModifier(token?.stats.dex)

  return (
    <li
      className={`initiative-entry${current ? ' current' : ''} side-${entry.side}`}
      data-testid={`initiative-entry-${entry.name}`}
      aria-current={current ? 'step' : undefined}
    >
      <span className="initiative-marker" aria-hidden="true">
        {current ? '▶' : ''}
      </span>
      <span className="initiative-name">{entry.name}</span>
      {editing && isGm ? (
        <form
          onSubmit={(event) => {
            event.preventDefault()
            const initiative = Number.parseInt(value, 10)
            if (Number.isFinite(initiative))
              sendIntent('combat:set', { entryId: entry.id, initiative })
            setEditing(false)
          }}
        >
          <input
            className="initiative-input"
            autoFocus
            inputMode="numeric"
            value={value}
            onChange={(event) => setValue(event.target.value)}
            onBlur={() => setEditing(false)}
            aria-label={t('init.for', { name: entry.name })}
          />
        </form>
      ) : (
        <button
          type="button"
          className="initiative-value"
          disabled={!isGm}
          onClick={() => {
            setValue(entry.initiative === null ? '' : String(entry.initiative))
            setEditing(true)
          }}
          title={isGm ? t('init.set') : undefined}
          data-testid={`initiative-value-${entry.name}`}
        >
          {entry.initiative ?? '—'}
        </button>
      )}
      {mine && entry.initiative === null && (
        <button
          type="button"
          className="chip"
          onClick={() => sendIntent('combat:roll', { entryId: entry.id, modifier })}
          data-testid="initiative-roll-mine"
          title={`d20 ${modifier >= 0 ? '+' : '−'} ${Math.abs(modifier)} (${t('init.dex')})`}
        >
          {t('init.roll')} {modifier ? `(${modifier > 0 ? '+' : ''}${modifier})` : ''}
        </button>
      )}
      {isGm && (
        <button
          type="button"
          className="initiative-remove"
          onClick={() => sendIntent('combat:remove', { entryId: entry.id })}
          aria-label={t('init.remove', { name: entry.name })}
        >
          ×
        </button>
      )}
    </li>
  )
}
