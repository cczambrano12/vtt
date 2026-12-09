import { parseFormula, type RulesHeading } from '@vtt/shared'
import markdownIt, {
  type MarkdownIt,
  type StateCore,
  type StateInline,
  type Token,
} from 'markdown-it'
import { renderDataview } from './dataview'
import { escapeHtml } from './escape'
import { renderStatblock } from './statblock'
import { collectRollTables, findRollTable, type RollTable } from './tables'
import { displayName, resolveDoc, resolveImage, type Vault, type VaultDoc } from './vault'

/**
 * Obsidian-flavoured Markdown → HTML for the rules panel. Raw HTML in the
 * source is escaped (`html: false`), so the only markup in the output is what
 * this file writes, with every value escaped.
 */

export type RenderEnv = {
  vault: Vault
  doc: VaultDoc
  /** GM-only documents are linkable (and listed by queries) only for the GM. */
  isGm: boolean
  headings: RulesHeading[]
  md: MarkdownIt
  /** Filled while parsing: the document's random tables. */
  rollTables?: RollTable[]
}

/** Heading anchor shared by headings and `[[Note#Heading]]` links. */
export function slugify(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

export const visible = (env: Pick<RenderEnv, 'isGm'>, doc: VaultDoc | null) =>
  doc !== null && (env.isGm || !doc.gmOnly)

const attr = (value: string) => escapeHtml(value)

/** A link to another rules document, or plain text when it can't be followed. */
export function docLink(
  env: RenderEnv,
  target: VaultDoc | null,
  labelHtml: string,
  heading = '',
): string {
  if (!visible(env, target)) return `<span class="rule-link unresolved">${labelHtml}</span>`
  const slug = heading ? slugify(heading) : ''
  return (
    `<a href="#" class="rule-link" data-rule-path="${attr(target!.path)}"` +
    (slug ? ` data-rule-heading="${attr(slug)}"` : '') +
    `>${labelHtml}</a>`
  )
}

export function imageTag(env: RenderEnv, target: string, alt: string, width?: string): string {
  const image = resolveImage(env.vault, target, env.doc.path)
  if (!image || (image.gmOnly && !env.isGm)) {
    return `<span class="rule-missing" title="${attr(target)}">${escapeHtml(alt || target)}</span>`
  }
  const size = width && /^\d{1,4}$/.test(width) ? ` width="${width}"` : ''
  return `<img class="rule-image" data-rule-image="${attr(image.path)}" alt="${attr(alt)}"${size} loading="lazy">`
}

/** A chip that rolls on a random table (`path` only when the table is in another note). */
function tableChip(table: RollTable, textHtml: string, path?: string): string {
  return (
    `<span class="rule-dice" data-dice="${attr(table.formula)}"` +
    (path ? ` data-roll-path="${attr(path)}"` : '') +
    ` data-roll-table="${attr(table.id)}">${textHtml}</span>`
  )
}

/**
 * A dice chip. `data-dice` (the normalised formula) is set only when the table
 * can roll it, so the client never has to second-guess the server.
 */
export function diceChip(env: RenderEnv, notation: string): string {
  // `[[Weapon Tables]]^WeaponType]]`: a roll on a table in another note, next
  // to a link to that note. A table that can't be found is just the link.
  const ref = /^\[\[([^\]|#^]+)(?:\]\])?\^([A-Za-z0-9-]+)/.exec(notation)
  const link = ref ?? /^\[\[([^\]|#^]+)/.exec(notation)
  if (link) {
    const target = link[1]!.trim()
    const doc = resolveDoc(env.vault, target, env.doc.path)
    const table = ref && visible(env, doc) ? findRollTable(env.vault, doc!, ref[2]!) : null
    if (!table) return docLink(env, doc, escapeHtml(target))
    const heading = table.title === doc!.title ? '' : table.title
    return `${tableChip(table, escapeHtml(table.title), doc!.path)} ${docLink(env, doc, escapeHtml(target), heading)}`
  }
  const text = escapeHtml(notation)
  try {
    const formula = escapeHtml(parseFormula(notation).text)
    return `<span class="rule-dice" data-dice="${formula}">${text}</span>`
  } catch {
    return `<span class="rule-dice">${text}</span>`
  }
}

const IMAGE_EXT = /\.(png|jpe?g|webp|gif|svg|bmp)$/i

/* ------------------------------ inline rules ------------------------------ */

/** `[[Note]]`, `[[Note#Heading|label]]`, `![[image.png|300]]`; `\|` inside tables. */
function wikilink(state: StateInline, silent: boolean): boolean {
  const start = state.pos
  const embed = state.src.charCodeAt(start) === 0x21 /* ! */
  const open = embed ? start + 1 : start
  if (state.src.slice(open, open + 2) !== '[[') return false
  const close = state.src.indexOf(']]', open + 2)
  if (close < 0 || close > state.posMax) return false
  const inner = state.src.slice(open + 2, close)
  if (!inner.trim() || inner.includes('\n') || inner.includes('[[')) return false

  if (!silent) {
    const [target = '', ...rest] = inner.replace(/\\\|/g, '|').split('|')
    const token = state.push(embed ? 'rule_embed' : 'rule_link', '', 0)
    token.meta = { target: target.trim(), label: rest.join('|').trim() }
  }
  state.pos = close + 2
  return true
}

/** `==highlight==` → `<mark>`. */
function highlight(state: StateInline, silent: boolean): boolean {
  const start = state.pos
  if (state.src.slice(start, start + 2) !== '==' || state.src.charCodeAt(start + 2) === 0x3d) {
    return false
  }
  const end = state.src.indexOf('==', start + 2)
  if (end < 0 || end > state.posMax || end === start + 2) return false
  if (silent) {
    state.pos = end + 2
    return true
  }
  const max = state.posMax
  state.push('mark_open', 'mark', 1)
  state.pos = start + 2
  state.posMax = end
  state.md.inline.tokenize(state)
  state.push('mark_close', 'mark', -1)
  state.pos = end + 2
  state.posMax = max
  return true
}

/** Inline `#tag`, shown as a quiet chip (the text is the tag, not a heading). */
function tag(state: StateInline, silent: boolean): boolean {
  const start = state.pos
  if (state.src.charCodeAt(start) !== 0x23 /* # */) return false
  const before = start === 0 ? ' ' : state.src[start - 1]!
  if (!/\s/.test(before)) return false
  const match = /^#([A-Za-z][\w/-]*)/.exec(state.src.slice(start, state.posMax))
  if (!match) return false
  if (!silent) state.push('rule_tag', '', 0).content = match[1]!
  state.pos = start + match[0].length
  return true
}

/* ------------------------------- core rules ------------------------------- */

const CALLOUT = /^\[!([\w-]+)\]([+-]?)[ \t]*(.*)$/

/**
 * `> [!note] Title` callouts. Runs before inline parsing, so the marker is cut
 * from the source text of the quote's first paragraph.
 */
function callouts(state: StateCore): void {
  const tokens = state.tokens
  for (let i = 0; i < tokens.length - 2; i++) {
    const quote = tokens[i]!
    if (quote.type !== 'blockquote_open') continue
    const paragraph = tokens[i + 1]!
    const inline = tokens[i + 2]!
    if (paragraph.type !== 'paragraph_open' || inline.type !== 'inline') continue
    const [first = '', ...rest] = inline.content.split('\n')
    const match = CALLOUT.exec(first.trim())
    if (!match) continue

    const kind = match[1]!.toLowerCase()
    quote.attrJoin('class', `callout callout-${kind.replace(/[^a-z0-9-]/g, '')}`)
    const title = new state.Token('callout_title', '', 0)
    title.content = match[3]?.trim() || kind.charAt(0).toUpperCase() + kind.slice(1)
    inline.content = rest.join('\n')
    if (inline.content.trim()) {
      tokens.splice(i + 1, 0, title)
    } else {
      // The marker was the whole paragraph: replace it with the title.
      tokens.splice(i + 1, 3, title)
    }
  }
}

/** Heading anchors (`data-heading`, not `id`: several documents share a page). */
function headingAnchors(state: StateCore): void {
  const env = state.env as RenderEnv
  const used = new Map<string, number>()
  const tokens = state.tokens
  for (let i = 0; i < tokens.length; i++) {
    const open = tokens[i]!
    if (open.type !== 'heading_open') continue
    const inline = tokens[i + 1]
    const text = inline ? inlineText(inline) : ''
    const base = slugify(text) || 'section'
    const count = used.get(base) ?? 0
    used.set(base, count + 1)
    const slug = count === 0 ? base : `${base}-${count}`
    open.attrSet('data-heading', slug)
    env.headings.push({ level: Number(open.tag.slice(1)), text, slug })
  }
}

function inlineText(token: Token): string {
  const parts: string[] = []
  for (const child of token.children ?? []) {
    if (child.type === 'text' || child.type === 'code_inline') parts.push(child.content)
    else if (child.type === 'rule_link') {
      const meta = child.meta as { target: string; label: string }
      parts.push(meta.label || meta.target.split('#')[0]!)
    } else if (child.type === 'softbreak') parts.push(' ')
  }
  return parts.join('').replace(/\s+/g, ' ').trim()
}

/* -------------------------------- renderer -------------------------------- */

function createMarkdown(): MarkdownIt {
  const md = markdownIt({ html: false, linkify: true, typographer: false, breaks: true })
  md.inline.ruler.before('escape', 'wikilink', wikilink)
  md.inline.ruler.before('emphasis', 'highlight', highlight)
  md.inline.ruler.push('rule_tag', tag)
  md.core.ruler.after('block', 'callouts', callouts)
  md.core.ruler.push('heading_anchors', headingAnchors)
  md.core.ruler.push('roll_tables', collectRollTables)

  const rules = md.renderer.rules

  rules.rule_link = (tokens, idx, _options, rawEnv) => {
    const env = rawEnv as RenderEnv
    const { target, label } = tokens[idx]!.meta as { target: string; label: string }
    const hash = target.indexOf('#')
    const note = hash < 0 ? target : target.slice(0, hash)
    const heading =
      hash < 0
        ? ''
        : target
            .slice(hash + 1)
            .replace(/^\^/, '')
            .trim()
    const doc = resolveDoc(env.vault, note, env.doc.path)
    const text = label || (heading ? (note ? `${note} › ${heading}` : heading) : note)
    return docLink(env, doc, escapeHtml(text), heading)
  }

  rules.rule_embed = (tokens, idx, _options, rawEnv) => {
    const env = rawEnv as RenderEnv
    const { target, label } = tokens[idx]!.meta as { target: string; label: string }
    const file = target.split('#')[0]!
    if (IMAGE_EXT.test(file)) {
      const width = /^\d+/.exec(label)?.[0]
      return imageTag(env, file, width ? '' : label, width)
    }
    // Note embeds become links: the panel shows one document at a time.
    const doc = resolveDoc(env.vault, file, env.doc.path)
    return docLink(env, doc, escapeHtml(label || file))
  }

  rules.rule_tag = (tokens, idx) =>
    `<span class="rule-tag">#${escapeHtml(tokens[idx]!.content)}</span>`

  rules.callout_title = (tokens, idx) =>
    `<p class="callout-title">${escapeHtml(tokens[idx]!.content)}</p>\n`

  // Dice Roller plugin notation: `dice: 2d6`, or `dice: [[Note]]^table` (a table roll).
  const defaultCode = rules.code_inline!
  rules.code_inline = (tokens, idx, options, rawEnv, self) => {
    const token = tokens[idx]!
    const dice = /^dice:\s*(.+)$/i.exec(token.content.trim())
    const table = (token.meta as { rollTable?: RollTable } | null)?.rollTable
    if (dice && table) return tableChip(table, escapeHtml(dice[1]!.trim()))
    if (dice) return diceChip(rawEnv as RenderEnv, dice[1]!.trim())
    return defaultCode(tokens, idx, options, rawEnv, self)
  }

  rules.table_open = () => '<div class="rule-table"><table>\n'
  rules.table_close = () => '</table></div>\n'

  const defaultFence = rules.fence!
  rules.fence = (tokens, idx, options, rawEnv, self) => {
    const env = rawEnv as RenderEnv
    const token = tokens[idx]!
    const lang = token.info.trim().split(/\s+/)[0]?.toLowerCase()
    if (lang === 'statblock') return renderStatblock(token.content, env)
    if (lang === 'dataview') return renderDataview(token.content, env)
    if (lang === 'button') return ''
    return defaultFence(tokens, idx, options, env, self)
  }

  // Links: vault-relative ones work like wikilinks, the rest open outside the app.
  const defaultLinkOpen =
    rules.link_open ??
    ((tokens, idx, options, _env, self) => self.renderToken(tokens, idx, options))
  rules.link_open = (tokens, idx, options, rawEnv, self) => {
    const env = rawEnv as RenderEnv
    const token = tokens[idx]!
    const href = String(token.attrGet('href') ?? '')
    if (href && !/^[a-z][a-z0-9+.-]*:/i.test(href) && !href.startsWith('#')) {
      let target = href
      try {
        target = decodeURIComponent(href)
      } catch {
        /* keep as written */
      }
      const [note = '', heading = ''] = target.split('#')
      const doc = resolveDoc(env.vault, note, env.doc.path)
      token.attrs = []
      if (visible(env, doc)) {
        token.attrSet('href', '#')
        token.attrSet('class', 'rule-link')
        token.attrSet('data-rule-path', doc!.path)
        if (heading) token.attrSet('data-rule-heading', slugify(heading))
      } else {
        token.attrSet('class', 'rule-link unresolved')
      }
      return defaultLinkOpen(tokens, idx, options, env, self)
    }
    token.attrSet('target', '_blank')
    token.attrSet('rel', 'noopener noreferrer')
    return defaultLinkOpen(tokens, idx, options, env, self)
  }

  rules.image = (tokens, idx, _options, rawEnv) => {
    const env = rawEnv as RenderEnv
    const token = tokens[idx]!
    const src = String(token.attrGet('src') ?? '')
    if (/^[a-z][a-z0-9+.-]*:/i.test(src)) {
      // Remote images would break the no-third-party CSP; show their text instead.
      return `<span class="rule-missing">${escapeHtml(token.content || src)}</span>`
    }
    let target = src
    try {
      target = decodeURIComponent(src)
    } catch {
      /* keep */
    }
    return imageTag(env, target, token.content)
  }

  return md
}

let shared: MarkdownIt | null = null

/** Parses without rendering (as the GM): what the core rules collect, in `env`. */
export function parseDoc(vault: Vault, doc: VaultDoc): RenderEnv {
  shared ??= createMarkdown()
  const env: RenderEnv = { vault, doc, isGm: true, headings: [], md: shared }
  shared.parse(doc.body, env)
  return env
}

export function renderDoc(
  vault: Vault,
  doc: VaultDoc,
  isGm: boolean,
): { html: string; headings: RulesHeading[] } {
  shared ??= createMarkdown()
  const env: RenderEnv = { vault, doc, isGm, headings: [], md: shared }
  let html = shared.render(doc.body, env)
  // A note that already links onward (its own list, a Dataview query) is left as written.
  if (!html.includes('class="rule-link"')) html += folderListing(env)
  return { html, headings: env.headings }
}

/**
 * A folder note (`Tables/Tables.md`) is the folder's landing page: Obsidian
 * shows the folder beside it, so the note is often only a title. The panel
 * lists the folder's documents below it instead.
 */
function folderListing(env: RenderEnv): string {
  const parts = env.doc.path.split('/')
  if (parts.length < 2 || displayName(parts.at(-1)!) !== displayName(parts.at(-2)!)) return ''
  const folder = parts.slice(0, -1).join('/')

  const list = (prefix: string): string => {
    const docs: VaultDoc[] = []
    const subfolders = new Set<string>()
    for (const doc of env.vault.docs.values()) {
      if (doc === env.doc || !doc.path.startsWith(`${prefix}/`) || !visible(env, doc)) continue
      const rest = doc.path.slice(prefix.length + 1)
      const slash = rest.indexOf('/')
      if (slash < 0) docs.push(doc)
      else subfolders.add(rest.slice(0, slash))
    }
    const items = [
      ...[...subfolders].map((name) => {
        const inner = list(`${prefix}/${name}`)
        return inner ? `<li>${escapeHtml(displayName(name))}${inner}</li>` : ''
      }),
      ...docs.map((doc) => `<li>${docLink(env, doc, escapeHtml(doc.title))}</li>`),
    ].filter(Boolean)
    return items.length > 0 ? `<ul>${items.join('')}</ul>` : ''
  }

  const items = list(folder)
  return items ? `<nav class="rule-folder">${items}</nav>\n` : ''
}
