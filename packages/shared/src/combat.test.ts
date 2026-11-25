import { describe, expect, it } from 'vitest'
import { orderCombat, type CombatEntry } from './entities'

const entry = (
  name: string,
  side: CombatEntry['side'],
  initiative: number | null,
): CombatEntry => ({
  id: `cbt_${name}`,
  tokenId: null,
  name,
  side,
  initiative,
})

describe('orderCombat', () => {
  it('puts the highest initiative first and unrolled entries last', () => {
    const order = orderCombat([
      entry('Goblin', 'foes', 9),
      entry('Ara', 'party', null),
      entry('Bram', 'party', 15),
      entry('Wolf', 'foes', null),
    ])
    expect(order.map((e) => e.name)).toEqual(['Bram', 'Goblin', 'Ara', 'Wolf'])
  })

  it('breaks ties in favour of the party, then by name', () => {
    const order = orderCombat([
      entry('Orc', 'foes', 12),
      entry('Cora', 'party', 12),
      entry('Ara', 'party', 12),
    ])
    expect(order.map((e) => e.name)).toEqual(['Ara', 'Cora', 'Orc'])
  })
})
