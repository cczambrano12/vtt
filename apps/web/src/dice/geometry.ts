import type { RollDie } from '@vtt/shared'
import {
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  DodecahedronGeometry,
  IcosahedronGeometry,
  Matrix4,
  OctahedronGeometry,
  Quaternion,
  TetrahedronGeometry,
  Vector3,
} from 'three'

/**
 * Dice shapes for the cosmetic tumble. Pure three.js geometry and maths (no
 * renderer), so the "settle to this face" logic is unit-testable in Node.
 *
 * Every shape is split into faces (coplanar triangles merged), each face gets
 * its own material group, UVs that frame a number upright, and a value.
 * Opposite faces sum to n + 1 like real dice. `settleQuaternion` returns the
 * orientation that shows a face to the camera (+Z) with its number upright.
 */

export type DieShape = 4 | 6 | 8 | 10 | 12 | 20

export type DieFace = {
  value: number
  normal: Vector3
  /** In-plane direction the number's top points to. */
  up: Vector3
  right: Vector3
  center: Vector3
}

export type DieModel = {
  shape: DieShape
  geometry: BufferGeometry
  /** Faces in material-group order. */
  faces: DieFace[]
}

export const VISUAL_SHAPES: readonly number[] = [4, 6, 8, 10, 12, 20]

/** One rendered die: its shape, which face lands up, and the label for each face. */
export type VisualDie = {
  shape: DieShape
  /** The face value that must end up facing the camera. */
  value: number
  label: (value: number) => string
  dropped: boolean
}

const d10Label = (value: number) => (value === 10 ? '0' : String(value))

/**
 * Turns server dice into rendered dice. A d100 is shown as the usual pair of
 * d10s (tens 00–90 and units 0–9); sizes without a physical die get no 3D die
 * and appear only on the result card.
 */
export function visualDice(dice: readonly RollDie[], limit = 20): VisualDie[] {
  const visuals: VisualDie[] = []
  for (const die of dice) {
    if (visuals.length >= limit) break
    const dropped = die.dropped ?? false
    if (die.sides === 100) {
      const tens = Math.floor((die.face % 100) / 10)
      const units = die.face % 10
      visuals.push({
        shape: 10,
        value: tens === 0 ? 10 : tens,
        label: (value) => `${value === 10 ? 0 : value}0`,
        dropped,
      })
      visuals.push({ shape: 10, value: units === 0 ? 10 : units, label: d10Label, dropped })
      continue
    }
    if (!VISUAL_SHAPES.includes(die.sides)) continue
    visuals.push({
      shape: die.sides as DieShape,
      value: die.face,
      label: die.sides === 10 ? d10Label : String,
      dropped,
    })
  }
  return visuals
}

const cache = new Map<DieShape, DieModel>()

export function dieModel(shape: DieShape): DieModel {
  const cached = cache.get(shape)
  if (cached) return cached
  const model = buildModel(shape)
  cache.set(shape, model)
  return model
}

export function faceFor(model: DieModel, value: number): number {
  const index = model.faces.findIndex((face) => face.value === value)
  if (index < 0) throw new Error(`d${model.shape} has no face ${value}`)
  return index
}

/** Orientation that turns `face` toward +Z with its number's top along +Y. */
export function settleQuaternion(face: DieFace): Quaternion {
  const basis = new Matrix4().makeBasis(face.right, face.up, face.normal)
  return new Quaternion().setFromRotationMatrix(basis).invert()
}

function baseGeometry(shape: DieShape): BufferGeometry {
  switch (shape) {
    case 4:
      return new TetrahedronGeometry(1.15)
    case 6:
      return new BoxGeometry(1.25, 1.25, 1.25)
    case 8:
      return new OctahedronGeometry(1)
    case 10:
      return trapezohedron()
    case 12:
      return new DodecahedronGeometry(0.95)
    case 20:
      return new IcosahedronGeometry(1)
  }
}

/**
 * Pentagonal trapezohedron (the d10): two apexes and two staggered rings of
 * five vertices. The ring offset makes each kite planar:
 * a = h · (1 − cos 36°) / (1 + cos 36°).
 */
function trapezohedron(): BufferGeometry {
  const h = 1
  const cos36 = Math.cos(Math.PI / 5)
  const a = (h * (1 - cos36)) / (1 + cos36)
  const r = 0.95
  const top = new Vector3(0, 0, h)
  const bottom = new Vector3(0, 0, -h)
  const ring = (index: number, z: number) => {
    const angle = (index * Math.PI) / 5
    return new Vector3(Math.cos(angle) * r, Math.sin(angle) * r, z)
  }
  const triangles: Vector3[] = []
  for (let i = 0; i < 5; i++) {
    const u0 = ring(2 * i, a)
    const l0 = ring(2 * i + 1, -a)
    const u1 = ring(2 * i + 2, a)
    const l1 = ring(2 * i + 3, -a)
    // Upper kite: top, u0, l0, u1 (counter-clockwise seen from outside).
    triangles.push(top, u0, l0, top, l0, u1)
    // Lower kite: bottom, l1, u1, l0.
    triangles.push(bottom, l1, u1, bottom, u1, l0)
  }
  const positions = new Float32Array(triangles.length * 3)
  triangles.forEach((point, index) => point.toArray(positions, index * 3))
  const geometry = new BufferGeometry()
  geometry.setAttribute('position', new BufferAttribute(positions, 3))
  return geometry
}

function buildModel(shape: DieShape): DieModel {
  const source = baseGeometry(shape)
  const flat = source.index ? source.toNonIndexed() : source
  const position = flat.getAttribute('position')

  type Group = { normal: Vector3; triangles: number[] }
  const groups: Group[] = []
  const a = new Vector3()
  const b = new Vector3()
  const c = new Vector3()
  for (let tri = 0; tri < position.count / 3; tri++) {
    a.fromBufferAttribute(position, tri * 3)
    b.fromBufferAttribute(position, tri * 3 + 1)
    c.fromBufferAttribute(position, tri * 3 + 2)
    const normal = new Vector3().subVectors(b, a).cross(new Vector3().subVectors(c, a)).normalize()
    // Outward: the centroid of a convex solid at the origin is "inside".
    const centroid = new Vector3().add(a).add(b).add(c).divideScalar(3)
    if (normal.dot(centroid) < 0) normal.negate()
    const group = groups.find((entry) => entry.normal.dot(normal) > 0.999)
    if (group) group.triangles.push(tri)
    else groups.push({ normal, triangles: [tri] })
  }
  if (groups.length !== shape) {
    throw new Error(`d${shape} geometry produced ${groups.length} faces`)
  }

  // Deterministic order, then values with opposite faces summing to n + 1.
  groups.sort(
    (p, q) => q.normal.z - p.normal.z || q.normal.y - p.normal.y || q.normal.x - p.normal.x,
  )
  const values = new Array<number>(groups.length).fill(0)
  const used = new Set<number>()
  const smallestFree = () => {
    for (let value = 1; value <= shape; value++) if (!used.has(value)) return value
    throw new Error('ran out of face values')
  }
  groups.forEach((group, index) => {
    if (values[index]) return
    const value = smallestFree()
    values[index] = value
    used.add(value)
    const opposite = groups.findIndex(
      (other, otherIndex) => !values[otherIndex] && other.normal.dot(group.normal) < -0.999,
    )
    if (opposite >= 0) {
      values[opposite] = shape + 1 - value
      used.add(shape + 1 - value)
    }
  })

  const outPositions: number[] = []
  const outNormals: number[] = []
  const outUvs: number[] = []
  const geometry = new BufferGeometry()
  const faces: DieFace[] = []
  let vertex = 0

  groups.forEach((group, faceIndex) => {
    const points: Vector3[] = []
    for (const tri of group.triangles) {
      for (let corner = 0; corner < 3; corner++) {
        points.push(new Vector3().fromBufferAttribute(position, tri * 3 + corner))
      }
    }
    const center = new Vector3()
    const unique = points.filter(
      (point, index) => points.findIndex((other) => other.distanceTo(point) < 1e-5) === index,
    )
    unique.forEach((point) => center.add(point))
    center.divideScalar(unique.length)

    const normal = group.normal
    const reference = Math.abs(normal.z) < 0.9 ? new Vector3(0, 0, 1) : new Vector3(0, 1, 0)
    const up = reference.sub(normal.clone().multiplyScalar(reference.dot(normal))).normalize()
    const right = new Vector3().crossVectors(up, normal).normalize()

    let extent = 0
    for (const point of unique) {
      const d = point.clone().sub(center)
      extent = Math.max(extent, Math.abs(d.dot(right)), Math.abs(d.dot(up)))
    }
    const span = extent * 2 || 1

    for (const point of points) {
      const d = point.clone().sub(center)
      outPositions.push(point.x, point.y, point.z)
      outNormals.push(normal.x, normal.y, normal.z)
      outUvs.push(d.dot(right) / span + 0.5, d.dot(up) / span + 0.5)
    }
    geometry.addGroup(vertex, points.length, faceIndex)
    vertex += points.length
    faces.push({ value: values[faceIndex]!, normal: normal.clone(), up, right, center })
  })

  geometry.setAttribute('position', new BufferAttribute(new Float32Array(outPositions), 3))
  geometry.setAttribute('normal', new BufferAttribute(new Float32Array(outNormals), 3))
  geometry.setAttribute('uv', new BufferAttribute(new Float32Array(outUvs), 2))
  source.dispose()
  if (flat !== source) flat.dispose()
  return { shape, geometry, faces }
}
