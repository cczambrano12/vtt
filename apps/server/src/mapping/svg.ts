import type { Floor } from './floor'

const ROCK = '#000000'
const FLOOR = '#b8ae9c'

/** A small picture of a floor, for the campaign page. */
export function floorSvg(floor: Floor, width: number, height: number): string {
  // Whole pixels are far finer than a thumbnail can show.
  const n = (value: number) => String(Math.round(value))
  const path = floor
    .map((ring) => `M${ring.map(([x, y]) => `${n(x)} ${n(y)}`).join('L')}Z`)
    .join('')
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n(width)} ${n(height)}">` +
    `<rect width="100%" height="100%" fill="${ROCK}"/>` +
    `<path d="${path}" fill="${FLOOR}" fill-rule="evenodd"/></svg>`
  )
}
