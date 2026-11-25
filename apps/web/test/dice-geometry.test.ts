import { describe, expect, it } from 'vitest'
import { Vector3 } from 'three'
import {
  dieModel,
  faceFor,
  settleQuaternion,
  visualDice,
  type DieShape,
} from '../src/dice/geometry'

const SHAPES: DieShape[] = [4, 6, 8, 10, 12, 20]

describe('dice geometry', () => {
  for (const shape of SHAPES) {
    it(`d${shape} has ${shape} faces numbered 1..${shape}`, () => {
      const model = dieModel(shape)
      expect(model.faces).toHaveLength(shape)
      expect(model.faces.map((face) => face.value).sort((a, b) => a - b)).toEqual(
        Array.from({ length: shape }, (_, index) => index + 1),
      )
      expect(model.geometry.groups).toHaveLength(shape)
    })

    it(`d${shape} settles every face toward the camera with its number upright`, () => {
      const model = dieModel(shape)
      for (let value = 1; value <= shape; value++) {
        const face = model.faces[faceFor(model, value)]!
        const q = settleQuaternion(face)
        const normal = face.normal.clone().applyQuaternion(q)
        const up = face.up.clone().applyQuaternion(q)
        expect(normal.distanceTo(new Vector3(0, 0, 1))).toBeLessThan(1e-6)
        expect(up.distanceTo(new Vector3(0, 1, 0))).toBeLessThan(1e-6)
        // And it is the face nearest the camera: every other normal points away more.
        for (const other of model.faces) {
          if (other === face) continue
          expect(other.normal.clone().applyQuaternion(q).z).toBeLessThan(normal.z - 1e-6)
        }
      }
    })
  }

  it('numbers opposite faces to sum to n + 1', () => {
    for (const shape of [6, 8, 10, 12, 20] as DieShape[]) {
      const model = dieModel(shape)
      for (const face of model.faces) {
        const opposite = model.faces.find((other) => other.normal.dot(face.normal) < -0.999)
        expect(opposite, `d${shape} face ${face.value}`).toBeDefined()
        expect(face.value + opposite!.value).toBe(shape + 1)
      }
    }
  })

  it('shows a d100 as tens and units d10s, and skips sizes with no physical die', () => {
    const visuals = visualDice([
      { sides: 100, face: 47, dropped: false },
      { sides: 100, face: 100, dropped: false },
      { sides: 3, face: 2, dropped: false },
      { sides: 20, face: 13, dropped: true },
    ])
    expect(visuals.map((die) => [die.shape, die.label(die.value)])).toEqual([
      [10, '40'],
      [10, '7'],
      [10, '00'],
      [10, '0'],
      [20, '13'],
    ])
    expect(visuals[4]!.dropped).toBe(true)
  })
})
