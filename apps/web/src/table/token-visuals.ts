import { t } from '../i18n'
import { shadowdark, type Token } from '@vtt/shared'

/**
 * Presentation-only token helpers shared by the Pixi stage, the sidebar and the
 * tests. Nothing here talks to the network or to a renderer.
 */

export const KIND_COLOR: Record<Token['kind'], number> = {
  pc: 0x8ab4f8,
  npc: 0x8fd6a0,
  monster: 0xf07a7a,
  object: 0xc9a227,
}

export const KIND_CSS: Record<Token['kind'], string> = {
  pc: '#8ab4f8',
  npc: '#8fd6a0',
  monster: '#f07a7a',
  object: '#c9a227',
}

/** Read at render time so a language switch applies. */
export const kindLabel = (kind: Token['kind']) => t(`kind.${kind}`)

/** System condition keys → glyphs, so the canvas never needs the whole system. */
export const CONDITION_ICONS: Record<string, string> = Object.fromEntries(
  shadowdark.conditions.map((condition) => [condition.key, condition.icon ?? '•']),
)

export const CONDITION_LABELS: Record<string, string> = Object.fromEntries(
  shadowdark.conditions.map((condition) => [condition.key, condition.label]),
)

export function conditionGlyphs(conditions: readonly string[], limit = 5): string {
  const glyphs = conditions.slice(0, limit).map((key) => CONDITION_ICONS[key] ?? '•')
  const extra = conditions.length - glyphs.length
  return extra > 0 ? `${glyphs.join('')}+${extra}` : glyphs.join('')
}

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).slice(0, 2)
  const letters = parts.map((part) => part[0]?.toUpperCase() ?? '').join('')
  return letters || '?'
}

/** World-space footprint for a token that should cover `cells` cells. */
export function tokenSizeForCells(cells: number, gridSize: number): { w: number; h: number } {
  const span = Math.max(gridSize, 8) * cells
  const size = Math.max(16, Math.round(span * 0.9))
  return { w: size, h: size }
}

export const SIZE_PRESETS = [1, 2, 3] as const
export type SizePreset = (typeof SIZE_PRESETS)[number]

/** The visible radius of a token, used for hit-testing and selection rings. */
export function tokenRadius(token: Pick<Token, 'w' | 'h'>): number {
  return Math.max(token.w, token.h) / 2
}
