export * from './ids'
export * from './grid'
export * from './geometry'
export * from './visibility'
export * from './draw'
export * from './dice'
export * from './entities'
export * from './events'
export * from './dto'
export * from './system'
export * from './rules'
export * from './systems/shadowdark'

import { shadowdark } from './systems/shadowdark'
import type { SystemDefinition } from './system'

export const SYSTEMS: Record<string, SystemDefinition> = {
  [shadowdark.id]: shadowdark,
}

export function getSystem(id: string): SystemDefinition {
  const system = SYSTEMS[id]
  if (!system) throw new Error(`Unknown system: ${id}`)
  return system
}
