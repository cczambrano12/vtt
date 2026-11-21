import { describe, expect, it } from 'vitest'
import {
  cellToWorld,
  clampToScene,
  feetBetween,
  rangeBand,
  snapToCellCenter,
  snapToVertex,
  worldToCell,
  type GridSpec,
} from './grid'

const grid: GridSpec = { type: 'square', size: 100, offsetX: 0, offsetY: 0 }

describe('grid conversion', () => {
  it('round-trips cell <-> world', () => {
    const world = cellToWorld(3, 4, grid)
    expect(world).toEqual({ x: 300, y: 400 })
    expect(worldToCell(world, grid)).toEqual({ col: 3, row: 4 })
  })

  it('floors into the containing cell', () => {
    expect(worldToCell({ x: 399, y: 1 }, grid)).toEqual({ col: 3, row: 0 })
  })

  it('snaps to cell centre and vertex', () => {
    expect(snapToCellCenter({ x: 321, y: 287 }, grid)).toEqual({ x: 350, y: 250 })
    expect(snapToVertex({ x: 321, y: 287 }, grid)).toEqual({ x: 300, y: 300 })
  })
})

describe('ranges', () => {
  it('measures in 5 ft cells', () => {
    expect(feetBetween({ x: 0, y: 0 }, { x: 300, y: 0 }, grid)).toBe(15)
  })

  it('maps to Shadowdark bands', () => {
    expect(rangeBand({ x: 0, y: 0 }, { x: 100, y: 0 }, grid)).toBe('close')
    expect(rangeBand({ x: 0, y: 0 }, { x: 500, y: 0 }, grid)).toBe('near')
    expect(rangeBand({ x: 0, y: 0 }, { x: 1100, y: 0 }, grid)).toBe('far')
    expect(rangeBand({ x: 0, y: 0 }, { x: 2000, y: 0 }, grid)).toBe('out')
  })
})

describe('clamping', () => {
  it('keeps points inside the scene', () => {
    expect(clampToScene({ x: -50, y: 5000 }, 3000, 2000)).toEqual({ x: 0, y: 2000 })
  })
})
