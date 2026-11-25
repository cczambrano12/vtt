import { describe, expect, it } from 'vitest'
import { DICE_LIMITS, evaluateFormula, FormulaError, parseFormula, quickFormula } from './dice'

const sequence = (...faces: number[]) => {
  let index = 0
  return (sides: number) => {
    const face = faces[index++ % faces.length]!
    if (face < 1 || face > sides) throw new Error(`fixture face ${face} out of d${sides}`)
    return face
  }
}

describe('parseFormula', () => {
  it('reads dice, keep rules and modifiers', () => {
    const parsed = parseFormula(' 2D20kh1 + 3 - 1d4 ')
    expect(parsed.text).toBe('2d20kh1-1d4+3')
    expect(parsed.groups).toEqual([
      { count: 2, sides: 20, keep: { mode: 'h', n: 1 }, sign: 1 },
      { count: 1, sides: 4, keep: null, sign: -1 },
    ])
    expect(parsed.modifier).toBe(3)
  })

  it('accepts shorthands', () => {
    expect(parseFormula('d20').text).toBe('1d20')
    expect(parseFormula('d%').text).toBe('1d100')
    expect(parseFormula('4d6k3').text).toBe('4d6kh3')
    expect(parseFormula('2d20kl').text).toBe('2d20kl1')
  })

  it('rejects nonsense and abuse', () => {
    for (const bad of ['', '2+', 'd1', 'd1001', 'abc', '1d20 2', '0d6', '2d20kh3', '+']) {
      expect(() => parseFormula(bad), bad).toThrow(FormulaError)
    }
    expect(() => parseFormula(`${DICE_LIMITS.dice + 1}d6`)).toThrow(/At most/)
    expect(() => parseFormula('5')).toThrow(/at least one die/)
  })
})

describe('evaluateFormula', () => {
  it('sums dice and the modifier', () => {
    const result = evaluateFormula(parseFormula('2d6+3'), sequence(4, 5))
    expect(result.dice.map((die) => die.face)).toEqual([4, 5])
    expect(result.total).toBe(12)
  })

  it('keeps the highest for advantage and the lowest for disadvantage', () => {
    const advantage = evaluateFormula(parseFormula('2d20kh1+2'), sequence(7, 15))
    expect(advantage.dice).toEqual([
      { sides: 20, face: 7, dropped: true },
      { sides: 20, face: 15, dropped: false },
    ])
    expect(advantage.total).toBe(17)
    const disadvantage = evaluateFormula(parseFormula('2d20kl1'), sequence(7, 15))
    expect(disadvantage.total).toBe(7)
  })

  it('breaks ties by keeping the earlier die', () => {
    const result = evaluateFormula(parseFormula('3d6kh2'), sequence(5, 5, 5))
    expect(result.dice.map((die) => die.dropped)).toEqual([false, false, true])
  })

  it('subtracts negative groups', () => {
    expect(evaluateFormula(parseFormula('1d8-1d4'), sequence(6, 3)).total).toBe(3)
  })
})

describe('quickFormula', () => {
  it('applies advantage only to d20s', () => {
    expect(quickFormula(20, 2, 'advantage')).toBe('2d20kh1+2')
    expect(quickFormula(20, -1, 'disadvantage')).toBe('2d20kl1-1')
    expect(quickFormula(6, 0, 'advantage')).toBe('1d6')
  })
})
