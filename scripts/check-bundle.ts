/**
 * Fails the build when the first-paint bundle grows past budget (doc 02 §10:
 * < 350 KB gzip) or when three.js leaks into it. "First paint" is everything
 * `index.html` loads directly: the entry script, its modulepreloads and CSS.
 * Lazy chunks (the dice tray, Pixi's renderer internals) are not counted, but
 * the table route (entry + the lazy Table page) gets the same budget.
 */
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'

const BUDGET_KB = 350
const dist = path.join(fileURLToPath(new URL('..', import.meta.url)), 'apps/web/dist')
const html = readFileSync(path.join(dist, 'index.html'), 'utf8')
const assets = [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+\.(?:js|css))"/g)].map(
  (match) => match[1]!,
)

let total = 0
const rows: string[] = []
for (const asset of new Set(assets)) {
  const bytes = readFileSync(path.join(dist, asset))
  const gzip = gzipSync(bytes, { level: 9 }).length
  total += gzip
  rows.push(`  ${asset}  ${(gzip / 1024).toFixed(1)} KB gzip`)
  if (asset.endsWith('.js') && bytes.includes('MeshStandardMaterial')) {
    console.error(`✗ three.js is in the initial bundle (${asset}); keep the dice module lazy.`)
    process.exit(1)
  }
}

console.log(rows.join('\n'))

// The table route: a player's real first screen (entry + the lazy Table page).
const table = readdirSync(path.join(dist, 'assets')).find((name) => /^Table-.*\.js$/.test(name))
if (table) {
  const bytes = readFileSync(path.join(dist, 'assets', table))
  if (bytes.includes('MeshStandardMaterial')) {
    console.error(`✗ three.js is in the Table chunk (${table}); keep the dice module lazy.`)
    process.exit(1)
  }
  const tableKb = (total + gzipSync(bytes, { level: 9 }).length) / 1024
  if (tableKb > BUDGET_KB) {
    console.error(
      `✗ the table route is ${tableKb.toFixed(1)} KB gzip; the budget is ${BUDGET_KB} KB.`,
    )
    process.exit(1)
  }
  console.log(`✓ table route ${tableKb.toFixed(1)} KB gzip (first paint + ${table})`)
}
const kb = total / 1024
if (kb > BUDGET_KB) {
  console.error(`✗ initial bundle is ${kb.toFixed(1)} KB gzip; the budget is ${BUDGET_KB} KB.`)
  process.exit(1)
}
console.log(`✓ initial bundle ${kb.toFixed(1)} KB gzip (budget ${BUDGET_KB} KB)`)
