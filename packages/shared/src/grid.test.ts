import { describe, expect, it } from 'vitest'
import {
  cellToWorld,
  clampToScene,
  feetBetween,
  hexCenter,
  hexCorners,
  nearestHexCenter,
  rangeBand,
  snapPoint,
  snapToCellCenter,
  snapToVertex,
  snapWallPoint,
  worldToCell,
  worldToHex,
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

describe('hex grid', () => {
  const hex: GridSpec = { type: 'hex', size: 100, offsetX: 40, offsetY: 60 }

  it('places the first centre at the offset', () => {
    expect(hexCenter(0, 0, hex)).toEqual({ x: 40, y: 60 })
  })

  it('shifts odd rows half a hex to the right', () => {
    const even = hexCenter(0, 0, hex)
    const odd = hexCenter(0, 1, hex)
    expect(odd.x - even.x).toBeCloseTo((Math.sqrt(3) * 100) / 2)
    expect(odd.y - even.y).toBeCloseTo(150)
  })

  it('round-trips axial coordinates', () => {
    for (let col = -3; col <= 3; col++) {
      for (let row = -3; row <= 3; row++) {
        const centre = hexCenter(col, row, hex)
        expect(worldToHex(centre, hex)).toEqual({ col, row })
      }
    }
  })

  it('snaps a point inside a hex to its centre', () => {
    const centre = hexCenter(2, 1, hex)
    const nudged = { x: centre.x + 10, y: centre.y - 12 }
    expect(nearestHexCenter(nudged, hex)).toEqual(centre)
    expect(snapPoint(nudged, hex, 'cell')).toEqual(centre)
  })

  it('draws six corners at the circumradius', () => {
    const centre = { x: 500, y: 400 }
    const corners = hexCorners(centre, 100)
    expect(corners).toHaveLength(6)
    for (const corner of corners) {
      expect(Math.hypot(corner.x - centre.x, corner.y - centre.y)).toBeCloseTo(100)
    }
    // Pointy-top: one vertex directly above the centre.
    expect(corners[0]).toEqual({ x: 500, y: 300 })
  })

  it('keeps square snapping unchanged', () => {
    expect(snapPoint({ x: 321, y: 287 }, grid, 'cell')).toEqual({ x: 350, y: 250 })
  })
})

describe('snapWallPoint', () => {
  it('snaps square grids to half-cell steps', () => {
    expect(snapWallPoint({ x: 141, y: 262 }, grid)).toEqual({ x: 150, y: 250 })
    expect(snapWallPoint({ x: 26, y: 74 }, grid)).toEqual({ x: 50, y: 50 })
  })

  it('snaps hex grids to the nearest corner or centre', () => {
    const hex: GridSpec = { type: 'hex', size: 60, offsetX: 0, offsetY: 0 }
    const center = hexCenter(2, 2, hex)
    expect(snapWallPoint({ x: center.x + 3, y: center.y - 2 }, hex)).toEqual(center)
    const corner = hexCorners(center, 60)[0]!
    const snapped = snapWallPoint({ x: corner.x + 2, y: corner.y + 3 }, hex)
    expect(snapped.x).toBeCloseTo(corner.x)
    expect(snapped.y).toBeCloseTo(corner.y)
  })

  it('leaves points alone without a grid', () => {
    expect(snapWallPoint({ x: 13, y: 7 }, { ...grid, type: 'none' })).toEqual({ x: 13, y: 7 })
  })
})
