import { escapeHtml } from './escape'
import { parse as parseYaml } from 'yaml'
import type { RenderEnv } from './markdown'
import { imageTag } from './markdown'

/**
 * Fantasy Statblocks code blocks (YAML) as a Shadowdark-style stat card. Only
 * the fields are read; the plugin's layouts and CSS are not reproduced.
 */

const STATS = ['S', 'D', 'C', 'I', 'W', 'Ch']

/** Ability sections, in card order. Keys are the plugin's. */
const SECTIONS: [key: string, title: string][] = [
  ['traits', ''],
  ['spells', 'Spells'],
  ['actions', 'Actions'],
  ['bonus_actions', 'Bonus actions'],
  ['reactions', 'Reactions'],
  ['legendary_actions', 'Legendary actions'],
  ['lair_actions', 'Lair actions'],
]

type Entry = { name?: unknown; desc?: unknown }

const text = (value: unknown): string => {
  if (value === null || value === undefined) return ''
  if (Array.isArray(value)) return value.map(text).filter(Boolean).join(', ')
  if (typeof value === 'object') return ''
  return String(value).trim()
}

/** `image: [[x.png]]` arrives from YAML as `[['x.png']]`. */
const imageName = (value: unknown): string => {
  let current = value
  while (Array.isArray(current)) current = current[0]
  return typeof current === 'string'
    ? current
        .replace(/^!?\[\[|\]\]$/g, '')
        .split('|')[0]!
        .trim()
    : ''
}

const signed = (value: unknown): string => {
  const number = Number(value)
  if (!Number.isFinite(number)) return escapeHtml(text(value))
  return number >= 0 ? `+${number}` : `${number}`
}

export function renderStatblock(source: string, env: RenderEnv): string {
  let data: Record<string, unknown>
  try {
    const parsed: unknown = parseYaml(source.replace(/%%[\s\S]*?%%/g, ''))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not a map')
    data = parsed as Record<string, unknown>
  } catch {
    return `<pre class="rule-raw">${escapeHtml(source)}</pre>\n`
  }

  const inline = (value: unknown) => env.md.renderInline(text(value), env)
  const out: string[] = ['<div class="statblock">']

  const image = imageName(data.image)
  if (image) out.push(`<div class="statblock-art">${imageTag(env, image, text(data.name))}</div>`)

  out.push(`<p class="statblock-name">${escapeHtml(text(data.name) || env.doc.title)}</p>`)
  if (text(data.description)) out.push(`<p class="statblock-desc">${inline(data.description)}</p>`)

  const facts: [string, unknown][] = [
    ['AC', data.ac],
    ['HP', data.hp],
    ['MV', data.mv ?? data.speed],
    ['AL', data.alignment],
    ['LV', data.level ?? data.cr],
  ]
  const factHtml = facts
    .filter(([, value]) => text(value))
    .map(([label, value]) => `<span><b>${label}</b> ${inline(value)}</span>`)
  if (factHtml.length > 0) out.push(`<p class="statblock-facts">${factHtml.join('')}</p>`)

  if (Array.isArray(data.stats) && data.stats.length > 0) {
    const cells = data.stats
      .slice(0, STATS.length)
      .map((value, i) => `<span><b>${STATS[i]}</b> ${signed(value)}</span>`)
    out.push(`<p class="statblock-stats">${cells.join('')}</p>`)
  }

  if (text(data.languages)) {
    out.push(`<p class="statblock-line"><b>Languages</b> ${inline(data.languages)}</p>`)
  }

  for (const [key, title] of SECTIONS) {
    const value = data[key]
    if (value === undefined || value === null) continue
    const entries = Array.isArray(value) ? value : [value]
    const items = entries
      .map((entry) => {
        if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
          const { name, desc } = entry as Entry
          if (name !== undefined || desc !== undefined) {
            const head = text(name) ? `<b>${inline(name)}.</b> ` : ''
            return `<p>${head}${inline(desc)}</p>`
          }
          // `- Level 1: spell, spell` style entries.
          return Object.entries(entry)
            .map(([label, desc]) => `<p><b>${escapeHtml(label)}.</b> ${inline(desc)}</p>`)
            .join('')
        }
        return text(entry) ? `<p>${inline(entry)}</p>` : ''
      })
      .filter(Boolean)
    if (items.length === 0) continue
    out.push(
      `<div class="statblock-section">${title ? `<p class="statblock-heading">${title}</p>` : ''}${items.join('')}</div>`,
    )
  }

  out.push('</div>\n')
  return out.join('\n')
}
