import { describe, expect, it } from 'vitest'
import {
  CONDITION_ICONS,
  KIND_COLOR,
  conditionGlyphs,
  initials,
  tokenRadius,
  tokenSizeForCells,
} from '../src/table/token-visuals'

describe('token visuals', () => {
  it('builds initials from one or two words', () => {
    expect(initials('Ogre')).toBe('O')
    expect(initials('Ara Vex')).toBe('AV')
    expect(initials('  the  sunken king ')).toBe('TS')
    expect(initials('')).toBe('?')
  })

  it('maps conditions to system glyphs and caps the row', () => {
    expect(conditionGlyphs([])).toBe('')
    expect(conditionGlyphs(['poisoned', 'stunned'])).toBe(
      `${CONDITION_ICONS.poisoned}${CONDITION_ICONS.stunned}`,
    )
    const many = ['blinded', 'frightened', 'grappled', 'prone', 'restrained', 'stunned', 'poisoned']
    expect(conditionGlyphs(many)).toContain('+2')
    expect(conditionGlyphs(['made-up'])).toBe('•')
  })

  it('keeps every kind visually distinct', () => {
    const colors = new Set(Object.values(KIND_COLOR))
    expect(colors.size).toBe(4)
  })

  it('snaps a token footprint just under a cell', () => {
    const one = tokenSizeForCells(1, 100)
    const two = tokenSizeForCells(2, 100)
    expect(one.w).toBe(90)
    expect(two.w).toBe(180)
    expect(one.h).toBe(one.w)
  })

  it('uses the longer side for the hit radius', () => {
    expect(tokenRadius({ w: 80, h: 120 })).toBe(60)
  })
})
