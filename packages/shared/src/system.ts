/**
 * System modules are *data*, not code. The client renders sheets and roll
 * dialogs generically from this description. If a system ever needs logic,
 * add a versioned `hooks` field later — do not turn this into a plugin runtime.
 */

export type StatType = 'number' | 'text' | 'resource'

export type StatDefinition = {
  key: string
  label: string
  abbr?: string
  type: StatType
  group?: 'attributes' | 'combat' | 'meta'
  min?: number
  max?: number
  default?: number | string
}

export type ConditionDefinition = {
  key: string
  label: string
  icon?: string
}

export type DiceTheme = {
  id: string
  label: string
  /** Body colour, in `#rrggbb`. */
  color: string
  /** Face/number colour, in `#rrggbb`. */
  textColor: string
}

export type SystemDefinition = {
  id: string
  name: string
  /** Which stats a token/character exposes. */
  stats: StatDefinition[]
  conditions: ConditionDefinition[]
  roll: {
    die: number
    /** Advantage/disadvantage as 2d20-keep-highest/lowest. */
    advantage: boolean
    /** Stat used as the default modifier, e.g. `dex`. */
    defaultModifier?: string
  }
  initiative: 'side' | 'individual' | 'none'
  diceThemes: DiceTheme[]
  /** Rules reference, read from `content/systems/<id>/rules` (an Obsidian vault). */
  rules?: {
    /**
     * Top-level vault folders only the GM may open, matched without their
     * ordering prefix (`6) Game Master` matches `Game Master`).
     */
    gmOnlyFolders: string[]
  }
  /** Default light attached to a player token, if any. */
  defaultTokenLight?: {
    enabled: boolean
    radius: number
    color: string
    intensity: number
  }
}
