import { getSystem, quickFormula, type Member, type RollMode, type RollResult } from '@vtt/shared'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { requestRoll, sendIntent } from '../app/socket'
import { themeById } from '../dice/player'
import { useDice } from '../dice/state'

const QUICK_DICE = [4, 6, 8, 10, 12, 20, 100]
const MODES: { mode: RollMode; label: string; hint: string }[] = [
  { mode: 'normal', label: 'Normal', hint: 'One d20' },
  { mode: 'advantage', label: 'Advantage', hint: 'Roll 2d20, keep the higher' },
  { mode: 'disadvantage', label: 'Disadvantage', hint: 'Roll 2d20, keep the lower' },
]

export type DiceTrayProps = {
  isGm: boolean
  self: Member | undefined
  members: Record<string, Member>
  rolls: RollResult[]
  onClose: () => void
}

/**
 * The roll dialog. Quick dice roll on one tap (advantage applies to d20s, as in
 * Shadowdark); a typed formula covers everything else. All controls are
 * buttons, so it works the same with a finger as with a mouse.
 */
export function DiceTray({ isGm, self, members, rolls, onClose }: DiceTrayProps) {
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
  const recent = rolls.slice(-8).reverse()

  return (
    <section className="dice-tray" aria-label="Dice" data-testid="dice-tray">
      <div className="row">
        <p className="sidebar-title grow">Dice</p>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          onClick={onClose}
          aria-label="Close dice"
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

      <div className="chip-row" role="radiogroup" aria-label="d20 mode">
        {MODES.map((entry) => (
          <button
            key={entry.mode}
            type="button"
            role="radio"
            aria-checked={mode === entry.mode}
            className={`chip${mode === entry.mode ? ' active' : ''}`}
            title={entry.hint}
            onClick={() => setMode(entry.mode)}
            data-testid={`dice-mode-${entry.mode}`}
          >
            {entry.label}
          </button>
        ))}
      </div>

      <div className="row">
        <span className="sidebar-label grow">Modifier</span>
        <button
          type="button"
          className="chip"
          onClick={() => setModifier(modifier - 1)}
          aria-label="Lower modifier"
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
          aria-label="Raise modifier"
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
          aria-label="Dice formula"
          data-testid="dice-formula"
          autoComplete="off"
        />
        <button type="submit" className="btn btn-primary btn-sm" data-testid="dice-roll">
          Roll
        </button>
      </form>
      <input
        value={label}
        onChange={(event) => setLabel(event.target.value)}
        placeholder="What for? (optional)"
        aria-label="Roll label"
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
          Secret roll (only you see it)
        </label>
      )}

      <div className="chip-row" role="radiogroup" aria-label="Your dice">
        {themes.map((theme) => (
          <button
            key={theme.id}
            type="button"
            role="radio"
            aria-checked={self?.diceTheme === theme.id}
            className={`chip${self?.diceTheme === theme.id ? ' active' : ''}`}
            title={theme.label}
            onClick={() => sendIntent('member:update', { diceTheme: theme.id })}
            data-testid={`dice-theme-${theme.id}`}
          >
            <span
              className="token-swatch"
              style={{ background: theme.color, borderColor: theme.textColor }}
            />
            {theme.label}
          </button>
        ))}
      </div>
      <label className="check">
        <input
          type="checkbox"
          checked={sound}
          onChange={(event) => setSound(event.target.checked)}
        />
        Dice sound
      </label>

      <ol className="dice-log" data-testid="dice-log">
        {recent.length === 0 && <li className="muted small">No rolls yet.</li>}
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
  const member = members[roll.memberId]
  const theme = themeById(roll.theme)
  return (
    <span className="roll-line" data-roll-id={roll.id}>
      <span
        className="token-swatch"
        style={{ background: theme.color, borderColor: theme.textColor }}
        aria-hidden="true"
      />
      <span className="roll-who">{member?.displayName ?? 'Someone'}</span>
      {roll.label && <span className="roll-label">{roll.label}</span>}
      <span className="roll-formula">{roll.formula}</span>
      {roll.secret && <span className="roll-secret">GM only</span>}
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
        </>
      ) : (
        <span className="muted">rolling…</span>
      )}
    </span>
  )
}
