import type { RulesSearchHit } from '@vtt/shared'
import { slugify } from './markdown'
import type { Vault, VaultDoc, VaultSection } from './vault'

/**
 * Plain in-memory search: a few hundred documents is far below the size where
 * an index would pay off. Every query word must appear somewhere in the
 * document (title, aliases, headings or text); titles and headings rank first.
 */

const MAX_HITS = 40
const SNIPPET_BEFORE = 60
const SNIPPET_AFTER = 140

/**
 * Lower-case without accents, one output character per input character, so
 * positions found in the folded text index the original text too.
 */
export function fold(text: string): string {
  let out = ''
  for (const ch of text) {
    const base = ch.normalize('NFD')[0] ?? ch
    const folded = base.toLowerCase()
    // Keep lengths aligned (a few characters lower-case to two code units).
    out += folded.length === ch.length ? folded : ch
  }
  return out
}

const countOf = (haystack: string, needle: string): number => {
  let count = 0
  let at = haystack.indexOf(needle)
  while (at >= 0 && count < 50) {
    count++
    at = haystack.indexOf(needle, at + needle.length)
  }
  return count
}

function snippet(text: string, terms: string[]): string {
  const folded = fold(text)
  let at = -1
  for (const term of terms) {
    const found = folded.indexOf(term)
    if (found >= 0 && (at < 0 || found < at)) at = found
  }
  if (at < 0)
    return text.length > SNIPPET_AFTER ? `${text.slice(0, SNIPPET_AFTER).trimEnd()}…` : text
  let start = Math.max(0, at - SNIPPET_BEFORE)
  let end = Math.min(text.length, at + SNIPPET_AFTER)
  // Prefer word boundaries.
  if (start > 0) start = text.indexOf(' ', start) + 1 || start
  if (end < text.length) end = text.lastIndexOf(' ', end) > at ? text.lastIndexOf(' ', end) : end
  return `${start > 0 ? '…' : ''}${text.slice(start, end).trim()}${end < text.length ? '…' : ''}`
}

type Scored = { doc: VaultDoc; score: number; section: VaultSection | null }

function scoreDoc(doc: VaultDoc, query: string, terms: string[]): Scored | null {
  const title = fold(doc.title)
  const aliases = doc.aliases.map(fold)
  const sections = doc.sections.map((section) => ({
    section,
    heading: section.heading ? fold(section.heading.text) : '',
    text: fold(section.text),
  }))
  const everything = [title, ...aliases, ...sections.flatMap((s) => [s.heading, s.text])].join('\n')
  if (!terms.every((term) => everything.includes(term))) return null

  let score = 0
  if (title === query) score += 120
  else if (title.startsWith(query)) score += 70
  else if (terms.every((term) => title.includes(term))) score += 45
  if (aliases.some((alias) => alias === query)) score += 90
  else if (aliases.some((alias) => terms.every((term) => alias.includes(term)))) score += 35

  // The section to land on: a matching heading first, else the densest text.
  let best: { section: VaultSection; weight: number } | null = null
  for (const entry of sections) {
    let weight = 0
    if (entry.heading && terms.every((term) => entry.heading.includes(term))) {
      weight += entry.heading === query ? 40 : 25
    }
    const inText = terms.every((term) => entry.text.includes(term) || entry.heading.includes(term))
    if (inText)
      weight += Math.min(
        10,
        terms.reduce((sum, term) => sum + countOf(entry.text, term), 0),
      )
    if (weight > 0 && (!best || weight > best.weight)) best = { section: entry.section, weight }
  }
  if (best) score += best.weight
  // Short, focused documents (a spell, a monster) beat long lists that mention the word.
  if (doc.sections.length <= 3) score += 3

  return { doc, score, section: best?.section ?? null }
}

export function searchVault(
  vault: Vault,
  rawQuery: string,
  canSee: (doc: VaultDoc) => boolean,
): RulesSearchHit[] {
  const query = fold(rawQuery.trim().replace(/\s+/g, ' '))
  const terms = [...new Set(query.split(' ').filter(Boolean))]
  if (terms.length === 0) return []

  const scored: Scored[] = []
  for (const doc of vault.docs.values()) {
    if (!canSee(doc)) continue
    const result = scoreDoc(doc, query, terms)
    if (result) scored.push(result)
  }
  scored.sort((a, b) => b.score - a.score || a.doc.title.localeCompare(b.doc.title))

  return scored.slice(0, MAX_HITS).map(({ doc, section }) => {
    const heading = section?.heading ?? null
    const source =
      section && section.text ? section.text : doc.sections.map((s) => s.text).join(' ')
    return {
      path: doc.path,
      title: doc.title,
      folders: doc.folders,
      heading: heading
        ? { level: heading.level, text: heading.text, slug: slugify(heading.text) }
        : null,
      snippet: snippet(source, terms),
    }
  })
}
