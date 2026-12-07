import { escapeHtml } from './escape'
import type { RenderEnv } from './markdown'
import { docLink, visible } from './markdown'
import type { VaultDoc } from './vault'

/**
 * The small part of Dataview (DQL) that rules vaults use, evaluated over
 * frontmatter at render time:
 *
 *   TABLE [WITHOUT ID] expr [AS "Name"], …   |   LIST [expr]
 *   FROM #tag | "folder"  (joined with `and` / `or`, `-` to exclude)
 *   WHERE cond [and|or cond …]   cond: contains(field, "x") | field = value | field != value | field
 *   SORT field [ASC|DESC], …
 *   LIMIT n
 *
 * Expressions: `field`, `file.name`, `file.link`, `file.folder`, `link(file.name, field)`.
 * Anything else renders a short notice instead of guessing.
 */

type Expr =
  | { kind: 'field'; name: string }
  | { kind: 'file'; prop: 'name' | 'link' | 'folder' }
  | { kind: 'link'; label: Expr }
  | { kind: 'string'; value: string }
  | { kind: 'number'; value: number }

type Cond =
  | { kind: 'contains'; field: Expr; value: Expr }
  | { kind: 'compare'; op: '=' | '!='; left: Expr; right: Expr }
  | { kind: 'truthy'; expr: Expr }

type Source = { negate: boolean; tag?: string; folder?: string }

type Query = {
  type: 'table' | 'list'
  withoutId: boolean
  columns: { expr: Expr; name: string }[]
  from: { sources: Source[]; joiner: 'and' | 'or' } | null
  where: { conds: Cond[]; joiner: 'and' | 'or' } | null
  sort: { expr: Expr; desc: boolean }[]
  limit: number | null
}

class Unsupported extends Error {}

/** Splits on commas that are not inside parentheses or quotes. */
function splitTop(text: string, separator: RegExp): string[] {
  const parts: string[] = []
  let depth = 0
  let quote = ''
  let start = 0
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!
    if (quote) {
      if (ch === quote) quote = ''
      continue
    }
    if (ch === '"' || ch === "'") quote = ch
    else if (ch === '(') depth++
    else if (ch === ')') depth--
    else if (depth === 0) {
      separator.lastIndex = 0
      const rest = text.slice(i)
      const match = separator.exec(rest)
      if (match && match.index === 0) {
        parts.push(text.slice(start, i))
        i += match[0].length - 1
        start = i + 1
      }
    }
  }
  parts.push(text.slice(start))
  return parts.map((part) => part.trim()).filter(Boolean)
}

function parseExpr(raw: string): Expr {
  const text = raw.trim()
  let match: RegExpExecArray | null
  if ((match = /^"(.*)"$|^'(.*)'$/.exec(text)))
    return { kind: 'string', value: match[1] ?? match[2] ?? '' }
  if (/^-?\d+(\.\d+)?$/.test(text)) return { kind: 'number', value: Number(text) }
  if ((match = /^file\.(name|link|folder)$/i.exec(text))) {
    return { kind: 'file', prop: match[1]!.toLowerCase() as 'name' | 'link' | 'folder' }
  }
  if ((match = /^link\s*\(\s*file\.(?:name|link|path)\s*(?:,\s*(.+))?\)$/i.exec(text))) {
    return { kind: 'link', label: match[1] ? parseExpr(match[1]) : { kind: 'file', prop: 'name' } }
  }
  if (/^[A-Za-z_][\w-]*$/.test(text)) return { kind: 'field', name: text }
  throw new Unsupported(text)
}

function parseCond(raw: string): Cond {
  const text = raw.trim()
  let match: RegExpExecArray | null
  if ((match = /^contains\s*\((.+)\)$/i.exec(text))) {
    const [field, value] = splitTop(match[1]!, /,/g)
    if (!field || !value) throw new Unsupported(text)
    return { kind: 'contains', field: parseExpr(field), value: parseExpr(value) }
  }
  if ((match = /^(.+?)\s*(!=|=)\s*(.+)$/.exec(text))) {
    return {
      kind: 'compare',
      op: match[2] as '=' | '!=',
      left: parseExpr(match[1]!),
      right: parseExpr(match[3]!),
    }
  }
  return { kind: 'truthy', expr: parseExpr(text) }
}

function joined<T>(text: string, parse: (part: string) => T): { items: T[]; joiner: 'and' | 'or' } {
  const ors = splitTop(text, /\s+or\s+/gi)
  const ands = splitTop(text, /\s+and\s+/gi)
  if (ors.length > 1 && ands.length > 1) throw new Unsupported(text)
  return ors.length > 1
    ? { items: ors.map(parse), joiner: 'or' }
    : { items: ands.map(parse), joiner: 'and' }
}

const CLAUSE = /^(TABLE|LIST|FROM|WHERE|SORT|LIMIT)\b/i

export function parseQuery(source: string): Query {
  // Clauses may share or span lines: split on the keywords at the top level.
  const flat = source.replace(/\s+/g, ' ').trim()
  const clauses: { keyword: string; body: string }[] = []
  for (const piece of splitTop(flat, /\s(?=(?:FROM|WHERE|SORT|LIMIT)\s)/gi)) {
    const match = CLAUSE.exec(piece)
    if (!match) throw new Unsupported(piece)
    clauses.push({ keyword: match[1]!.toUpperCase(), body: piece.slice(match[0].length).trim() })
  }

  const head = clauses.shift()
  if (!head || (head.keyword !== 'TABLE' && head.keyword !== 'LIST')) throw new Unsupported(flat)
  const query: Query = {
    type: head.keyword === 'TABLE' ? 'table' : 'list',
    withoutId: false,
    columns: [],
    from: null,
    where: null,
    sort: [],
    limit: null,
  }

  let columns = head.body
  if (/^WITHOUT\s+ID\b/i.test(columns)) {
    query.withoutId = true
    columns = columns.replace(/^WITHOUT\s+ID\b/i, '').trim()
  }
  for (const column of splitTop(columns, /,/g)) {
    const match = /^(.+?)\s+AS\s+(?:"([^"]+)"|'([^']+)'|(.+))$/i.exec(column)
    const expr = parseExpr(match ? match[1]! : column)
    const name = match ? (match[2] ?? match[3] ?? match[4]!).trim() : column
    query.columns.push({ expr, name })
  }
  if (query.type === 'list' && query.columns.length > 1) throw new Unsupported(head.body)

  for (const clause of clauses) {
    if (clause.keyword === 'FROM') {
      const { items, joiner } = joined(clause.body, (part): Source => {
        const negate = part.startsWith('-') || /^!/.test(part)
        const body = part.replace(/^[-!]\s*/, '')
        if (body.startsWith('#')) return { negate, tag: body.slice(1).toLowerCase() }
        const folder = /^"(.*)"$/.exec(body)
        if (folder) return { negate, folder: folder[1]!.replace(/\/$/, '') }
        throw new Unsupported(part)
      })
      query.from = { sources: items, joiner }
    } else if (clause.keyword === 'WHERE') {
      const { items, joiner } = joined(clause.body, parseCond)
      query.where = { conds: items, joiner }
    } else if (clause.keyword === 'SORT') {
      for (const part of splitTop(clause.body, /,/g)) {
        const match = /^(.+?)(?:\s+(ASC|DESC|ascending|descending))?$/i.exec(part)!
        query.sort.push({ expr: parseExpr(match[1]!), desc: /^desc/i.test(match[2] ?? '') })
      }
    } else if (clause.keyword === 'LIMIT') {
      const limit = Number(clause.body)
      if (!Number.isInteger(limit) || limit < 0) throw new Unsupported(clause.body)
      query.limit = limit
    } else {
      throw new Unsupported(clause.keyword)
    }
  }
  return query
}

/* -------------------------------- evaluate -------------------------------- */

const fileName = (doc: VaultDoc) => doc.path.split('/').pop() ?? doc.path

function value(expr: Expr, doc: VaultDoc): unknown {
  switch (expr.kind) {
    case 'string':
    case 'number':
      return expr.value
    case 'file':
      return expr.prop === 'folder' ? doc.path.split('/').slice(0, -1).join('/') : fileName(doc)
    case 'link':
      return value(expr.label, doc)
    case 'field': {
      const key = Object.keys(doc.frontmatter).find(
        (name) => name.toLowerCase() === expr.name.toLowerCase(),
      )
      return key === undefined ? undefined : doc.frontmatter[key]
    }
  }
}

const lower = (input: unknown) => String(input ?? '').toLowerCase()

function test(cond: Cond, doc: VaultDoc): boolean {
  if (cond.kind === 'truthy') {
    const result = value(cond.expr, doc)
    return Array.isArray(result) ? result.length > 0 : Boolean(result)
  }
  if (cond.kind === 'contains') {
    const haystack = value(cond.field, doc)
    const needle = value(cond.value, doc)
    if (Array.isArray(haystack)) return haystack.some((item) => lower(item) === lower(needle))
    return lower(haystack).includes(lower(needle))
  }
  const left = value(cond.left, doc)
  const right = value(cond.right, doc)
  const equal =
    typeof left === 'number' || typeof right === 'number'
      ? Number(left) === Number(right)
      : lower(left) === lower(right)
  return cond.op === '=' ? equal : !equal
}

function inSource(source: Source, doc: VaultDoc): boolean {
  const hit = source.tag
    ? doc.tags.some((tag) => tag === source.tag || tag.startsWith(`${source.tag}/`))
    : doc.path.toLowerCase().startsWith(`${source.folder!.toLowerCase()}/`)
  return source.negate ? !hit : hit
}

function compare(a: unknown, b: unknown): number {
  if (a === undefined || a === null) return b === undefined || b === null ? 0 : 1
  if (b === undefined || b === null) return -1
  if (typeof a === 'number' && typeof b === 'number') return a - b
  return String(a).localeCompare(String(b), 'en', { numeric: true, sensitivity: 'base' })
}

/** A link label from a field: `[[Note|Label]]` → `Label`; the bare file name → the title. */
function label(raw: unknown, doc: VaultDoc): string {
  if (typeof raw !== 'string' && typeof raw !== 'number') return doc.title
  const text = String(raw)
    .replace(/!?\[\[([^\]]+)\]\]/g, (_all, inner: string) => {
      const [target = '', alias] = inner.split('|')
      return alias ?? target
    })
    .replace(/\s+/g, ' ')
    .trim()
  return !text || text === fileName(doc) ? doc.title : text
}

function cell(expr: Expr, doc: VaultDoc, env: RenderEnv): string {
  if (expr.kind === 'link' || (expr.kind === 'file' && expr.prop !== 'folder')) {
    return docLink(env, doc, escapeHtml(label(value(expr, doc), doc)))
  }
  const result = value(expr, doc)
  if (result === undefined || result === null) return ''
  if (typeof result === 'object' && !Array.isArray(result)) return ''
  const text = Array.isArray(result) ? result.map(String).join(', ') : String(result)
  // Frontmatter values may hold wikilinks or dice notation: render them inline.
  return env.md.renderInline(text, env)
}

export function renderDataview(source: string, env: RenderEnv): string {
  let query: Query
  try {
    query = parseQuery(source)
  } catch (error) {
    const detail = error instanceof Unsupported ? error.message : 'query'
    return `<p class="rule-notice">Dataview query not supported here (${escapeHtml(detail.slice(0, 80))}).</p>\n`
  }

  let docs = [...env.vault.docs.values()].filter((doc) => visible(env, doc) && doc !== env.doc)
  if (query.from) {
    const { sources, joiner } = query.from
    docs = docs.filter((doc) =>
      joiner === 'or'
        ? sources.some((s) => inSource(s, doc))
        : sources.every((s) => inSource(s, doc)),
    )
  }
  if (query.where) {
    const { conds, joiner } = query.where
    docs = docs.filter((doc) =>
      joiner === 'or' ? conds.some((c) => test(c, doc)) : conds.every((c) => test(c, doc)),
    )
  }
  const order =
    query.sort.length > 0
      ? query.sort
      : [{ expr: { kind: 'file', prop: 'name' } as Expr, desc: false }]
  docs.sort((a, b) => {
    for (const { expr, desc } of order) {
      const result = compare(value(expr, a), value(expr, b))
      if (result !== 0) return desc ? -result : result
    }
    return 0
  })
  if (query.limit !== null) docs = docs.slice(0, query.limit)

  if (docs.length === 0) return '<p class="rule-notice">No matching entries.</p>\n'

  if (query.type === 'list') {
    const extra = query.columns[0]
    const items = docs.map((doc) => {
      const link = docLink(env, doc, escapeHtml(doc.title))
      const more = extra ? cell(extra.expr, doc, env) : ''
      return `<li>${link}${more ? `: ${more}` : ''}</li>`
    })
    return `<ul class="rule-query">\n${items.join('\n')}\n</ul>\n`
  }

  const headers = [
    ...(query.withoutId ? [] : ['File']),
    ...query.columns.map((column) => column.name),
  ]
  const rows = docs.map((doc) => {
    const cells = [
      ...(query.withoutId ? [] : [docLink(env, doc, escapeHtml(doc.title))]),
      ...query.columns.map((column) => cell(column.expr, doc, env)),
    ]
    return `<tr>${cells.map((html) => `<td>${html}</td>`).join('')}</tr>`
  })
  return (
    '<div class="rule-table"><table class="rule-query">\n' +
    `<thead><tr>${headers.map((name) => `<th>${escapeHtml(name)}</th>`).join('')}</tr></thead>\n` +
    `<tbody>\n${rows.join('\n')}\n</tbody></table></div>\n`
  )
}
