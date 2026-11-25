import { describe, expect, it } from 'vitest'
import { abilityModifier } from '../src/table/InitiativePanel'

describe('abilityModifier', () => {
  it('follows the Shadowdark score table', () => {
    expect([3, 8, 9, 10, 11, 12, 14, 16, 18].map(abilityModifier)).toEqual([
      -4, -1, -1, 0, 0, 1, 2, 3, 4,
    ])
  })

  it('caps at −4 and +4', () => {
    expect(abilityModifier(1)).toBe(-4)
    expect(abilityModifier(20)).toBe(4)
  })

  it('treats missing or junk scores as +0', () => {
    expect(abilityModifier(undefined)).toBe(0)
    expect(abilityModifier('lots')).toBe(0)
    expect(abilityModifier('14')).toBe(2)
  })
})
