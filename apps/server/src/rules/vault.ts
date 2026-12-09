import { existsSync, readdirSync, readFileSync, statSync, watch, type FSWatcher } from 'node:fs'
import path from 'node:path'
import { getSystem, type RulesDocSummary } from '@vtt/shared'
import { parse as parseYaml } from 'yaml'
import { env } from '../env'

/**
 * A system's rules as an Obsidian vault on disk (`content/systems/<id>/rules`).
 * Licensed text: it is never committed, only read here and served to members of
 * a campaign that uses the system. Nothing is written back.
 */

export const IMAGE_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
}

export type VaultSection = {
  heading: { level: number; text: string } | null
  /** Searchable plain text of the section, heading excluded. */
  text: string
}

export type VaultDoc = RulesDocSummary & {
  /** Markdown after the frontmatter. */
  body: string
  frontmatter: Record<string, unknown>
  /** Lower-case, without `#`; frontmatter and inline tags. */
  tags: string[]
  sections: VaultSection[]
  /** Line (in `body`) → id of a block-id line (`^WeaponType`) that stood there alone. */
  blockIds: Map<number, string>
}

export type VaultImage = { path: string; file: string; gmOnly: boolean }

export type Vault = {
  systemId: string
  systemName: string
  root: string
  docs: Map<string, VaultDoc>
  /** Lower-case basename and aliases → documents (several when names collide). */
  byKey: Map<string, VaultDoc[]>
  /** Lower-case file name → attachments with that name. */
  images: Map<string, VaultImage[]>
  imagesByPath: Map<string, VaultImage>
  /** Rendered HTML, per audience; dropped with the vault when files change. */
  renderCache: Map<string, unknown>
}

/** `6) Game Master` → `Game Master`: the vault orders folders with a numeric prefix. */
export const displayName = (name: string) => name.replace(/^\d+\)\s*/, '').trim() || name

export const rulesRoot = (systemId: string) =>
  path.join(env.contentDir, 'systems', systemId, 'rules')

const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/

function splitFrontmatter(source: string): { data: Record<string, unknown>; body: string } {
  const match = FRONTMATTER.exec(source)
  if (!match) return { data: {}, body: source }
  let data: unknown = null
  const yaml = match[1] ?? ''
  try {
    data = parseYaml(yaml)
  } catch {
    // Obsidian accepts tab-indented lists; YAML does not.
    try {
      data = parseYaml(yaml.replace(/^\t+/gm, (tabs) => '  '.repeat(tabs.length)))
    } catch {
      data = null
    }
  }
  return {
    data:
      data && typeof data === 'object' && !Array.isArray(data)
        ? (data as Record<string, unknown>)
        : {},
    body: source.slice(match[0].length),
  }
}

const strings = (value: unknown): string[] =>
  (Array.isArray(value) ? value : [value])
    .filter(
      (entry): entry is string | number => typeof entry === 'string' || typeof entry === 'number',
    )
    .map((entry) => String(entry).trim())
    .filter(Boolean)

/**
 * The basename, unless it is a hyphenated slug (`Power-word-kill`) with an
 * alias that spells the same words properly (`Power Word Kill`).
 */
function titleFor(basename: string, aliases: string[]): string {
  const name = displayName(basename)
  if (!/-/.test(name) || /\s/.test(name)) return name
  const letters = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
  return aliases.find((alias) => letters(alias) === letters(name)) ?? name
}

const BLOCK_ID = /(^|[ \t])\^([A-Za-z0-9-]+)[ \t]*$/gm

/**
 * Obsidian comments and block ids never reach the reader. Line numbers are
 * kept (a comment leaves its line breaks), so block ids can be found again.
 */
export function cleanMarkdown(body: string): string {
  return stripComments(body).replace(BLOCK_ID, '$1')
}

const stripComments = (body: string) =>
  body.replace(/\r\n?/g, '\n').replace(/%%[\s\S]*?%%/g, (comment) => comment.replace(/[^\n]/g, ''))

/** Block ids on a line of their own (how Obsidian names a table), by line. */
function blockIdLines(body: string): Map<number, string> {
  const ids = new Map<number, string>()
  stripComments(body)
    .split('\n')
    .forEach((line, index) => {
      const match = /^[ \t]*\^([A-Za-z0-9-]+)[ \t]*$/.exec(line)
      if (match) ids.set(index, match[1]!)
    })
  return ids
}

/** Rough Markdown → text for search; precise enough to find and quote. */
export function plainText(markdown: string): string {
  return (
    markdown
      .replace(/`dice:\s*\[\[([^\]|#^]+)[^`]*`/gi, '$1')
      .replace(/`dice:\s*([^`]*)`/gi, '$1')
      .replace(/```(?:dataview|button)[\s\S]*?```/g, ' ')
      // Statblocks: keep the values (name, description, abilities), not the YAML keys.
      .replace(/```statblock\n([\s\S]*?)```/g, (_all, yaml: string) =>
        yaml
          .split('\n')
          .filter((line) => !/^\s*(image|stats|modifier|cr|hit_dice|source)\s*:/i.test(line))
          .map((line) => line.replace(/^\s*-?\s*"?[\w-]+"?\s*:\s*/, '').replace(/^["']|["']$/g, ''))
          .join(' '),
      )
      .replace(/```[a-z]*\n?/g, ' ')
      .replace(/!?\[\[([^\]]+)\]\]/g, (_all, inner: string) => {
        const [target = '', alias] = inner.replace(/\\\|/g, '|').split('|')
        return alias ?? target.replace(/#/g, ' ')
      })
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/^>\s*\[![\w-]+\][+-]?/gm, ' ')
      .replace(/^\s*\|?[\s:|-]+\|[\s:|-]*$/gm, ' ')
      .replace(/[*_`>|=~]+/g, ' ')
      .replace(/^#{1,6}\s+/gm, '')
      .replace(/\s+/g, ' ')
      .trim()
  )
}

function sectionsOf(body: string): VaultSection[] {
  const sections: VaultSection[] = []
  let current: { heading: VaultSection['heading']; lines: string[] } = { heading: null, lines: [] }
  let fenced = false
  const flush = () => {
    const text = plainText(current.lines.join('\n'))
    if (text || current.heading) sections.push({ heading: current.heading, text })
  }
  for (const line of body.split('\n')) {
    if (/^\s*```/.test(line)) fenced = !fenced
    const match = fenced ? null : /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line)
    if (match) {
      flush()
      current = { heading: { level: match[1]!.length, text: plainText(match[2]!) }, lines: [] }
    } else {
      current.lines.push(line)
    }
  }
  flush()
  return sections
}

function walk(dir: string, out: string[]): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) walk(full, out)
    else if (entry.isFile()) out.push(full)
  }
}

const pushKey = <T>(map: Map<string, T[]>, key: string, value: T) => {
  const normal = key.trim().toLowerCase()
  if (!normal) return
  const list = map.get(normal)
  if (!list) map.set(normal, [value])
  else if (!list.includes(value)) list.push(value)
}

export function loadVault(systemId: string, root = rulesRoot(systemId)): Vault | null {
  if (!existsSync(root) || !statSync(root).isDirectory()) return null
  const system = getSystem(systemId)
  const gmFolders = new Set((system.rules?.gmOnlyFolders ?? []).map((name) => name.toLowerCase()))
  const isGmOnly = (rel: string) => {
    const top = rel.split('/')[0] ?? ''
    return rel.includes('/') && gmFolders.has(displayName(top).toLowerCase())
  }

  const files: string[] = []
  walk(root, files)
  files.sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))

  const vault: Vault = {
    systemId,
    systemName: system.name,
    root,
    docs: new Map(),
    byKey: new Map(),
    images: new Map(),
    imagesByPath: new Map(),
    renderCache: new Map(),
  }

  for (const file of files) {
    const rel = path.relative(root, file).split(path.sep).join('/')
    const ext = path.extname(file).toLowerCase()
    if (IMAGE_TYPES[ext]) {
      const image = { path: rel, file, gmOnly: isGmOnly(rel) }
      pushKey(vault.images, path.basename(rel), image)
      vault.imagesByPath.set(rel, image)
      continue
    }
    if (ext !== '.md') continue

    const basename = path.basename(rel, '.md')
    const source = readFileSync(file, 'utf8')
    // An empty name is a template file; `<% tp.` is an unexpanded Templater note.
    if (!basename.trim() || source.includes('<% tp.')) continue

    const { data, body: raw } = splitFrontmatter(source)
    const body = cleanMarkdown(raw)
    const aliases = strings(data.aliases).filter((alias) => alias !== basename)
    const inlineTags = [...body.matchAll(/(?:^|\s)#([A-Za-z][\w/-]*)/g)].map((match) => match[1]!)
    const tags = [
      ...new Set(
        [...strings(data.tags), ...inlineTags].map((tag) => tag.replace(/^#/, '').toLowerCase()),
      ),
    ]
    const docPath = rel.slice(0, -3)
    const doc: VaultDoc = {
      path: docPath,
      title: titleFor(basename, aliases),
      folders: rel.split('/').slice(0, -1).map(displayName),
      aliases,
      gmOnly: isGmOnly(rel),
      body,
      frontmatter: data,
      tags,
      sections: sectionsOf(body),
      blockIds: blockIdLines(raw),
    }
    vault.docs.set(docPath, doc)
    pushKey(vault.byKey, basename, doc)
    for (const alias of aliases) pushKey(vault.byKey, alias, doc)
  }

  return vault
}

/** Folders shared from the start of two vault paths: Obsidian's tie-break for equal names. */
function sharedDepth(a: string, b: string): number {
  const left = a.split('/')
  const right = b.split('/')
  let depth = 0
  while (depth < left.length - 1 && left[depth] === right[depth]) depth++
  return depth
}

function closest<T extends { path: string }>(candidates: T[], from: string): T | null {
  let best: T | null = null
  let bestDepth = -1
  for (const candidate of candidates) {
    const depth = sharedDepth(candidate.path, from)
    if (depth > bestDepth) {
      best = candidate
      bestDepth = depth
    }
  }
  return best
}

/**
 * Resolves a wikilink target the way Obsidian does: by name or alias anywhere in
 * the vault, case-insensitive, or by a trailing path (`Gear/Armor`). When names
 * collide, the note nearest the linking note wins.
 */
export function resolveDoc(vault: Vault, target: string, from: string): VaultDoc | null {
  const name = target.trim().replace(/\.md$/i, '')
  if (!name) return vault.docs.get(from) ?? null
  if (name.includes('/')) {
    const suffix = name.toLowerCase()
    const matches = [...vault.docs.values()].filter((doc) => {
      const lower = doc.path.toLowerCase()
      return lower === suffix || lower.endsWith(`/${suffix}`)
    })
    return closest(matches, from)
  }
  return closest(vault.byKey.get(name.toLowerCase()) ?? [], from)
}

export function resolveImage(vault: Vault, target: string, from: string): VaultImage | null {
  const name = target.trim()
  if (name.includes('/')) {
    const folder = from.split('/').slice(0, -1).join('/')
    const relative = path.posix.normalize(path.posix.join(folder, name))
    const direct = vault.imagesByPath.get(relative) ?? vault.imagesByPath.get(name)
    if (direct) return direct
  }
  return closest(vault.images.get(path.posix.basename(name).toLowerCase()) ?? [], from)
}

/* ---------------------------------- cache ---------------------------------- */

type Entry = { vault: Vault | null; watcher: FSWatcher | null }
const cache = new Map<string, Entry>()

/**
 * The parsed vault, kept until a file under it changes (or, where recursive
 * watching is unavailable, for the life of the process).
 */
export function getVault(systemId: string): Vault | null {
  const cached = cache.get(systemId)
  if (cached) return cached.vault

  const root = rulesRoot(systemId)
  const vault = loadVault(systemId, root)
  // Not cached when missing: copying the vault in later works without a restart.
  if (!vault) return null
  let watcher: FSWatcher | null = null
  if (!env.isTest) {
    try {
      watcher = watch(root, { recursive: true, persistent: false }, () => dropVault(systemId))
      watcher.on('error', () => dropVault(systemId))
    } catch {
      watcher = null
    }
  }
  cache.set(systemId, { vault, watcher })
  return vault
}

export function dropVault(systemId?: string): void {
  for (const [id, entry] of cache) {
    if (systemId && id !== systemId) continue
    entry.watcher?.close()
    cache.delete(id)
  }
}
