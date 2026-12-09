import { getSystem, quickFormula, type Member, type RollMode, type RollResult } from '@vtt/shared'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { requestRoll, sendIntent } from '../app/socket'
import { themeById } from '../dice/player'
import { useDice } from '../dice/state'
import { useT } from '../i18n'
import { themeLabel } from '../i18n/localize'

const QUICK_DICE = [4, 6, 8, 10, 12, 20, 100]
const MODES: { mode: RollMode }[] = [
  { mode: 'normal' },
  { mode: 'advantage' },
  { mode: 'disadvantage' },
]

/** Server-made labels ("Initiative: Ogre") are English; show them in the UI language. */
function rollLabel(label: string, t: ReturnType<typeof useT>): string {
  const initiative = /^Initiative: (.*)$/.exec(label)
  if (!initiative) return label
  const who = initiative[1] === 'foes' ? t('dice.foes') : initiative[1]!
  return t('dice.initiative', { who })
}

export type DiceTrayProps = {
  isGm: boolean
  self: Member | undefined
  members: Record<string, Member>
  rolls: RollResult[]
  onClose: () => void
  /** The table panel is open on the right: sit beside it. */
  besidePanel?: boolean
}

/**
 * The roll dialog. Quick dice roll on one tap (advantage applies to d20s, as in
 * Shadowdark); a typed formula covers everything else. All controls are
 * buttons, so it works the same with a finger as with a mouse.
 */
export function DiceTray({
  isGm,
  self,
  members,
  rolls,
  onClose,
  besidePanel = false,
}: DiceTrayProps) {
  const t = useT()
  const mode = useDice((state) => state.mode)
  const modifier = useDice((state) => state.modifier)
  const secret = useDice((state) => state.secret)
  const sound = useDice((state) => state.sound)
  const revealed = useDice((state) => state.revealed)
  const focusRequest = useDice((state) => state.focusRequest)
  const { setMode, setModifier, setSecret, setSound } = useDice.getState()

  const [formula, setFormula] = useState('')
  const [label, setLabel] = useState('')
  const [error, setError] = useState<string | null>(null)
  const input = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    if (focusRequest > 0) input.current?.focus()
  }, [focusRequest])

  const roll = (text: string) => {
    const result = requestRoll({ formula: text, secret: isGm && secret, label: label.trim() })
    setError('error' in result ? result.error : null)
    return !('error' in result)
  }

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (formula.trim() && roll(formula)) setFormula('')
  }

  const themes = getSystem('shadowdark').diceThemes
  const selectedTheme = themes.find((theme) => theme.id === self?.diceTheme)
  const recent = rolls.slice(-8).reverse()

  return (
    <section
      className={`dice-tray${besidePanel ? ' beside-panel' : ''}`}
      aria-label={t('dice.title')}
      data-testid="dice-tray"
    >
      <div className="row">
        <p className="sidebar-title grow">{t('dice.title')}</p>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          onClick={onClose}
          aria-label={t('dice.close')}
        >
          ×
        </button>
      </div>

      <div className="dice-quick">
        {QUICK_DICE.map((sides) => (
          <button
            key={sides}
            type="button"
            className="die-btn"
            onClick={() => roll(quickFormula(sides, modifier, mode))}
            title={quickFormula(sides, modifier, mode)}
            data-testid={`dice-d${sides}`}
          >
            d{sides}
          </button>
        ))}
      </div>

      <div className="chip-row" role="radiogroup" aria-label={t('dice.d20mode')}>
        {MODES.map((entry) => (
          <button
            key={entry.mode}
            type="button"
            role="radio"
            aria-checked={mode === entry.mode}
            className={`chip${mode === entry.mode ? ' active' : ''}`}
            title={t(`dice.hint.${entry.mode}`)}
            onClick={() => setMode(entry.mode)}
            data-testid={`dice-mode-${entry.mode}`}
          >
            {t(`dice.mode.${entry.mode}`)}
          </button>
        ))}
      </div>

      <div className="row">
        <span className="sidebar-label grow">{t('dice.modifier')}</span>
        <button
          type="button"
          className="chip"
          onClick={() => setModifier(modifier - 1)}
          aria-label={t('dice.lower')}
          data-testid="dice-mod-minus"
        >
          −
        </button>
        <strong className="dice-mod" data-testid="dice-mod">
          {modifier >= 0 ? `+${modifier}` : modifier}
        </strong>
        <button
          type="button"
          className="chip"
          onClick={() => setModifier(modifier + 1)}
          aria-label={t('dice.raise')}
          data-testid="dice-mod-plus"
        >
          +
        </button>
      </div>

      <form className="dice-form" onSubmit={submit}>
        <input
          ref={input}
          value={formula}
          onChange={(event) => setFormula(event.target.value)}
          placeholder="2d6+1, 2d20kh1…"
          aria-label={t('dice.formula')}
          data-testid="dice-formula"
          autoComplete="off"
        />
        <button type="submit" className="btn btn-primary btn-sm" data-testid="dice-roll">
          {t('dice.roll')}
        </button>
      </form>
      <input
        value={label}
        onChange={(event) => setLabel(event.target.value)}
        placeholder={t('dice.labelPlaceholder')}
        aria-label={t('dice.label')}
        maxLength={60}
      />
      {error && (
        <p className="note note-bad small" role="alert">
          {error}
        </p>
      )}

      {isGm && (
        <label className="check">
          <input
            type="checkbox"
            checked={secret}
            onChange={(event) => setSecret(event.target.checked)}
            data-testid="dice-secret"
          />
          {t('dice.secret')}
        </label>
      )}

      <div className="dice-themes-head small muted">
        {t('dice.yours')}
        {selectedTheme && <strong>{themeLabel(selectedTheme.id, selectedTheme.label)}</strong>}
      </div>
      <div className="dice-themes" role="radiogroup" aria-label={t('dice.yours')}>
        {themes.map((theme) => {
          const name = themeLabel(theme.id, theme.label)
          return (
            <button
              key={theme.id}
              type="button"
              role="radio"
              aria-checked={self?.diceTheme === theme.id}
              aria-label={name}
              className={`dice-theme${self?.diceTheme === theme.id ? ' active' : ''}`}
              title={name}
              style={{ background: theme.color, color: theme.textColor }}
              onClick={() => sendIntent('member:update', { diceTheme: theme.id })}
              data-testid={`dice-theme-${theme.id}`}
            >
              <span aria-hidden="true" />
            </button>
          )
        })}
      </div>
      <label className="check">
        <input
          type="checkbox"
          checked={sound}
          onChange={(event) => setSound(event.target.checked)}
        />
        {t('dice.sound')}
      </label>

      <ol className="dice-log" data-testid="dice-log">
        {recent.length === 0 && <li className="muted small">{t('dice.none')}</li>}
        {recent.map((entry) => (
          <li key={entry.id}>
            <RollLine roll={entry} members={members} revealed={Boolean(revealed[entry.id])} />
          </li>
        ))}
      </ol>
    </section>
  )
}

/** One roll as text: who, what for, the dice (dropped ones struck through), total. */
export function RollLine({
  roll,
  members,
  revealed,
}: {
  roll: RollResult
  members: Record<string, Member>
  revealed: boolean
}) {
  const t = useT()
  const member = members[roll.memberId]
  const theme = themeById(roll.theme)
  return (
    <span className="roll-line" data-roll-id={roll.id}>
      <span
        className="token-swatch"
        style={{ background: theme.color, borderColor: theme.textColor }}
        aria-hidden="true"
      />
      <span className="roll-who">{member?.displayName ?? t('chat.someone')}</span>
      {roll.label && <span className="roll-label">{rollLabel(roll.label, t)}</span>}
      <span className="roll-formula">{roll.formula}</span>
      {roll.secret && <span className="roll-secret">{t('dice.gmOnly')}</span>}
      {revealed ? (
        <>
          <span className="roll-dice">
            {roll.dice.map((die, index) => (
              <span key={index} className={die.dropped ? 'die-dropped' : undefined}>
                {die.face}
              </span>
            ))}
          </span>
          <strong className="roll-total" data-testid="roll-total">
            {roll.total}
          </strong>
          {roll.outcome && (
            <span className="roll-outcome" data-testid="roll-outcome">
              {roll.outcome}
            </span>
          )}
        </>
      ) : (
        <span className="muted">{t('dice.rolling')}</span>
      )}
    </span>
  )
}
