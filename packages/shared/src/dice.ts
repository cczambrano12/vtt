import type { DiceTheme } from './system'

/**
 * Dice formulas (FR-7). Parsed identically by the roll dialog and the server;
 * only the server rolls. Grammar, case and spaces ignored:
 *
 *   formula := term (('+' | '-') term)*
 *   term    := [N] 'd' (M | '%') [ 'k' ['h' | 'l'] [K] ]  |  integer
 *
 * `2d20kh1` is Shadowdark advantage, `2d20kl1` disadvantage, `d%` is a d100.
 */

export type DiceGroup = {
  count: number
  sides: number
  /** Keep the highest or lowest `n` dice of the group. */
  keep: { mode: 'h' | 'l'; n: number } | null
  sign: 1 | -1
}

export type ParsedFormula = {
  groups: DiceGroup[]
  modifier: number
  /** Normalised text, e.g. `2d20kh1+3`. */
  text: string
}

export type RolledDie = { sides: number; face: number; dropped: boolean }

export const DICE_LIMITS = { dice: 50, groups: 10, sides: 1000, modifier: 10_000 } as const

export class FormulaError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'FormulaError'
  }
}

const TERM = /^([+-]?)(?:(\d*)d(\d+|%)(?:k([hl]?)(\d*))?|(\d+))/

export function parseFormula(input: string): ParsedFormula {
  // Spaces are ignored, but not between digits: "1d20 2" is a typo, not a d202.
  if (/[\dd%]\s+\d/i.test(input)) throw new FormulaError(`Cannot read “${input.trim()}”.`)
  const source = input.toLowerCase().replace(/\s+/g, '')
  if (!source) throw new FormulaError('Type a formula such as 1d20+2.')

  const groups: DiceGroup[] = []
  let modifier = 0
  let rest = source
  let first = true
  while (rest.length > 0) {
    const match = TERM.exec(rest)
    if (!match || (!first && !match[1])) {
      throw new FormulaError(`Cannot read “${rest}”.`)
    }
    first = false
    const sign: 1 | -1 = match[1] === '-' ? -1 : 1
    if (match[6] !== undefined) {
      modifier += sign * Number(match[6])
    } else {
      const count = match[2] ? Number(match[2]) : 1
      const sides = match[3] === '%' ? 100 : Number(match[3])
      if (count < 1) throw new FormulaError('Roll at least one die.')
      if (sides < 2 || sides > DICE_LIMITS.sides) {
        throw new FormulaError(`Dice need 2 to ${DICE_LIMITS.sides} sides.`)
      }
      let keep: DiceGroup['keep'] = null
      if (match[4] !== undefined && match[0].includes('k')) {
        const n = match[5] ? Number(match[5]) : 1
        if (n < 1 || n > count) throw new FormulaError(`Cannot keep ${n} of ${count} dice.`)
        keep = { mode: match[4] === 'l' ? 'l' : 'h', n }
      }
      groups.push({ count, sides, keep, sign })
    }
    rest = rest.slice(match[0].length)
  }

  if (groups.length === 0) throw new FormulaError('Roll at least one die.')
  if (groups.length > DICE_LIMITS.groups) throw new FormulaError('Too many dice groups.')
  const total = groups.reduce((sum, group) => sum + group.count, 0)
  if (total > DICE_LIMITS.dice) throw new FormulaError(`At most ${DICE_LIMITS.dice} dice per roll.`)
  if (Math.abs(modifier) > DICE_LIMITS.modifier) throw new FormulaError('Modifier too large.')

  return { groups, modifier, text: formatFormula(groups, modifier) }
}

export function formatFormula(groups: DiceGroup[], modifier: number): string {
  let text = ''
  groups.forEach((group, index) => {
    if (group.sign < 0) text += '-'
    else if (index > 0) text += '+'
    text += `${group.count}d${group.sides}`
    if (group.keep) text += `k${group.keep.mode}${group.keep.n}`
  })
  if (modifier > 0) text += `+${modifier}`
  if (modifier < 0) text += `${modifier}`
  return text
}

/**
 * Rolls a parsed formula. `rng(sides)` must return an integer in [1, sides];
 * the server passes `crypto.randomInt`, tests pass a fixed sequence.
 */
export function evaluateFormula(
  parsed: ParsedFormula,
  rng: (sides: number) => number,
): { dice: RolledDie[]; modifier: number; total: number } {
  const dice: RolledDie[] = []
  let total = parsed.modifier
  for (const group of parsed.groups) {
    const rolled: RolledDie[] = []
    for (let index = 0; index < group.count; index++) {
      rolled.push({ sides: group.sides, face: rng(group.sides), dropped: false })
    }
    if (group.keep) {
      // Stable order: ties keep the earlier die.
      const order = rolled
        .map((die, index) => ({ die, index }))
        .sort((a, b) =>
          group.keep!.mode === 'h'
            ? b.die.face - a.die.face || a.index - b.index
            : a.die.face - b.die.face || a.index - b.index,
        )
      order.slice(group.keep.n).forEach(({ die }) => {
        die.dropped = true
      })
    }
    for (const die of rolled) if (!die.dropped) total += group.sign * die.face
    dice.push(...rolled)
  }
  return { dice, modifier: parsed.modifier, total }
}

export type RollMode = 'normal' | 'advantage' | 'disadvantage'

/** The quick-roll formula for one die type, with Shadowdark advantage on d20s. */
export function quickFormula(sides: number, modifier: number, mode: RollMode): string {
  const base =
    sides === 20 && mode === 'advantage'
      ? '2d20kh1'
      : sides === 20 && mode === 'disadvantage'
        ? '2d20kl1'
        : `1d${sides}`
  return formatFormula(parseFormula(base).groups, modifier)
}

/**
 * Dice themes come from the campaign's system definition (`diceThemes`), so a
 * ruleset can bring its own palette. Unknown ids fall back to the first one.
 */
export function findDiceTheme(themes: readonly DiceTheme[], id: string): DiceTheme {
  return themes.find((theme) => theme.id === id) ?? themes[0]!
}
