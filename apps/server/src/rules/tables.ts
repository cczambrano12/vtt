import { evaluateFormula, parseFormula } from '@vtt/shared'
import type { StateCore, Token } from 'markdown-it'
import type { RenderEnv } from './markdown'
import { parseDoc } from './markdown'
import type { Vault, VaultDoc } from './vault'

/**
 * Random tables in the Dice Roller plugin's shape: a Markdown table whose first
 * header cell is a dice notation (`dice: d20`), one row per result range. The
 * die is rolled on the server and the matching row is the outcome.
 *
 * A table is named by the block id on the line after it (`^WeaponType`, what
 * `dice: [[Weapon Tables]]^WeaponType]]` points at), else by its place among
 * the document's roll tables (`t0`, `t1`, …).
 */

export type RollTableRow = { min: number; max: number; cells: string[] }

export type RollTable = {
  id: string
  /** Normalised formula from the header cell. */
  formula: string
  /** The heading above the table, else the document title. */
  title: string
  /** Header cells after the dice column. */
  columns: string[]
  rows: RollTableRow[]
}

const DICE_HEADER = /^`dice:\s*([^`[]+?)\s*`$/i

/** A cell's Markdown as plain text for a roll card. */
export function cellText(markdown: string): string {
  return markdown
    .replace(/\\\|/g, '|')
    .replace(/`dice:\s*([^`]*)`/gi, '$1')
    .replace(/!?\[\[([^\]]+)\]\]/g, (_all, inner: string) => {
      const [target = '', alias] = inner.split('|')
      return (alias ?? target.split('#')[0]!).trim()
    })
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__|==|~~|`)/g, '')
    .replace(/(^|\s)[*_](\S[^*_]*?)[*_](?=\s|$|[.,;:!?)])/g, '$1$2')
    .replace(/\s+/g, ' ')
    .trim()
}

/** `7`, `2-3`, `91–00`, `12+`, `3.`; `00` is 100 on a d100. */
function rangeOf(cell: string, top: number): { min: number; max: number } | null {
  const match = /^(\d{1,3})\s*(?:[-–—]\s*(\d{1,3})|(\+))?\.?$/.exec(cellText(cell))
  if (!match) return null
  const value = (digits: string) => {
    const number = Number(digits)
    return number === 0 && top >= 100 ? 100 : number
  }
  const min = value(match[1]!)
  const max = match[3] ? Number.POSITIVE_INFINITY : match[2] ? value(match[2]) : min
  return max >= min ? { min, max } : null
}

/** Highest total a formula can roll, for `00` rows; dice only, modifiers aside. */
function topOf(formula: ReturnType<typeof parseFormula>): number {
  return /d100\b/.test(formula.text) ? 100 : 0
}

/**
 * Core rule: finds the roll tables of the document being parsed, records them
 * in `env.rollTables`, and marks each header chip with its table id so the
 * renderer can make it roll the table.
 */
export function collectRollTables(state: StateCore): void {
  const env = state.env as RenderEnv
  const tables: RollTable[] = []
  const tokens = state.tokens
  let heading = ''

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!
    if (token.type === 'heading_open') {
      heading = cellText(tokens[i + 1]?.content ?? '')
      continue
    }
    if (token.type !== 'table_open') continue

    // Header cells and body rows, as inline tokens.
    const header: Token[] = []
    const rows: Token[][] = []
    let row: Token[] | null = null
    let inBody = false
    let end = i
    for (let j = i + 1; j < tokens.length; j++) {
      const inner = tokens[j]!
      if (inner.type === 'table_close') {
        end = j
        break
      }
      if (inner.type === 'tbody_open') inBody = true
      else if (inner.type === 'tr_open' && inBody) rows.push((row = []))
      else if (inner.type === 'inline') (inBody ? row : header)?.push(inner)
    }

    const notation = DICE_HEADER.exec(header[0]?.content.trim() ?? '')?.[1]
    let parsed: ReturnType<typeof parseFormula> | null = null
    try {
      parsed = notation ? parseFormula(notation) : null
    } catch {
      parsed = null
    }
    if (parsed) {
      const top = topOf(parsed)
      const after = token.map?.[1] ?? -1
      const id =
        env.doc.blockIds.get(after) ?? env.doc.blockIds.get(after + 1) ?? `t${tables.length}`
      const table: RollTable = {
        id,
        formula: parsed.text,
        title: heading || env.doc.title,
        columns: header.slice(1).map((cell) => cellText(cell.content)),
        rows: rows.flatMap((cells) => {
          const range = rangeOf(cells[0]?.content ?? '', top)
          return range ? [{ ...range, cells: cells.slice(1).map((cell) => cell.content) }] : []
        }),
      }
      if (table.rows.length > 0) {
        tables.push(table)
        const chip = header[0]!.children?.find((child) => child.type === 'code_inline')
        if (chip) chip.meta = { ...(chip.meta as object), rollTable: table }
      }
    }
    i = end
  }
  env.rollTables = tables
}

const cache = new WeakMap<VaultDoc, RollTable[]>()

/** The document's roll tables (parsed once per vault load). */
export function rollTablesOf(vault: Vault, doc: VaultDoc): RollTable[] {
  let tables = cache.get(doc)
  if (!tables) {
    tables = parseDoc(vault, doc).rollTables ?? []
    cache.set(doc, tables)
  }
  return tables
}

export function findRollTable(vault: Vault, doc: VaultDoc, id: string): RollTable | null {
  return rollTablesOf(vault, doc).find((table) => table.id === id) ?? null
}

const OUTCOME_MAX = 400

/**
 * The row a total lands on, as text: one column bare, several as `Column: value`.
 * Dice in the row are rolled too (`dice: 2d4` guards → `5 (2d4)` guards), with `die`.
 */
export function outcomeOf(
  table: RollTable,
  total: number,
  die: (sides: number) => number,
): string | null {
  const row = table.rows.find((entry) => total >= entry.min && total <= entry.max)
  if (!row) return null
  const rollInline = (markdown: string) =>
    markdown.replace(/`dice:\s*([^`[]+?)\s*`/gi, (all, notation: string) => {
      try {
        const parsed = parseFormula(notation)
        return `${evaluateFormula(parsed, die).total} (${parsed.text})`
      } catch {
        return all
      }
    })
  const cells = row.cells.map((cell) => cellText(rollInline(cell)))
  const text =
    cells.length <= 1
      ? (cells[0] ?? '')
      : cells
          .map((cell, index) => (table.columns[index] ? `${table.columns[index]}: ${cell}` : cell))
          .filter((_, index) => cells[index])
          .join(' · ')
  return text.length > OUTCOME_MAX ? `${text.slice(0, OUTCOME_MAX - 1).trimEnd()}…` : text || null
}
