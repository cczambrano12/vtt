/**
 * Restore: `pnpm restore <backup-name | latest> [--force]`.
 *
 * Stop the app first (it refuses while the local API answers, unless
 * --force). The current data directory is never deleted: it is moved aside to
 * `<data>.before-restore-<stamp>`, so a wrong restore is one rename away from
 * undone. After copying, pending migrations are applied, so an older backup
 * comes back on the current schema.
 */
import { spawnSync } from 'node:child_process'
import {
  copyFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
} from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
try {
  process.loadEnvFile(path.join(root, '.env'))
} catch {
  /* defaults */
}

const FILE_DIRS = ['uploads', 'thumbs', 'tiles']
const dataDir = path.resolve(root, process.env.DATA_DIR ?? './data')
const backupsDir = path.resolve(root, process.env.BACKUP_DIR ?? './backups')
const port = Number(process.env.PORT ?? 3000)
const force = process.argv.includes('--force')
const which = process.argv.slice(2).find((value) => !value.startsWith('--'))

const fail = (message: string): never => {
  console.error(message)
  process.exit(1)
}

if (!which) fail('Usage: pnpm restore <backup-name | latest> [--force]')
if (!existsSync(backupsDir)) fail(`No backups directory at ${backupsDir}`)

const candidates = readdirSync(backupsDir)
  .filter((entry) => existsSync(path.join(backupsDir, entry, 'manifest.json')))
  .sort()
const name = which === 'latest' ? candidates.at(-1) : candidates.find((entry) => entry === which)
if (!name) fail(`No backup named ${which}. Available:\n  ${candidates.join('\n  ') || '(none)'}`)
const source = path.join(backupsDir, name!)
const manifest = JSON.parse(readFileSync(path.join(source, 'manifest.json'), 'utf8')) as {
  counts?: Record<string, number>
  createdAt?: string
}

// A running server holds the database open; swapping it underneath would lose writes.
try {
  const response = await fetch(`http://127.0.0.1:${port}/api/health`, {
    signal: AbortSignal.timeout(1500),
  })
  if (response.ok && !force) fail('The app is running. Stop it first (or pass --force).')
} catch {
  /* not running: good */
}

const check = spawnSync('sqlite3', [path.join(source, 'vtt.db'), 'PRAGMA integrity_check;'], {
  encoding: 'utf8',
})
if (check.error) fail('The sqlite3 CLI is required to verify the backup.')
if (check.stdout.trim() !== 'ok')
  fail(`Backup database failed integrity_check: ${check.stdout.trim()}`)

const stamp = new Date().toISOString().replaceAll(':', '-').replace(/\..+$/, '')
const aside = `${dataDir}.before-restore-${stamp}`
if (existsSync(dataDir)) renameSync(dataDir, aside)
mkdirSync(dataDir, { recursive: true })

copyFileSync(path.join(source, 'vtt.db'), path.join(dataDir, 'vtt.db'))
let files = 0
for (const dir of FILE_DIRS) {
  const from = path.join(source, dir)
  if (!existsSync(from)) continue
  for (const entry of readdirSync(from, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue
    const file = path.join(entry.parentPath, entry.name)
    const to = path.join(dataDir, dir, path.relative(from, file))
    mkdirSync(path.dirname(to), { recursive: true })
    try {
      linkSync(file, to)
    } catch {
      copyFileSync(file, to)
    }
    files += 1
  }
}

const migrate = spawnSync('pnpm', ['--filter', '@vtt/server', 'db:migrate'], {
  cwd: root,
  env: { ...process.env, DATA_DIR: dataDir },
  encoding: 'utf8',
})
if (migrate.status !== 0) {
  fail(`Restored files, but migrations failed:\n${migrate.stderr || migrate.stdout}`)
}

console.log(`Restored ${name} (${manifest.createdAt ?? 'unknown date'}) into ${dataDir}`)
console.log(`  ${files} files; ${JSON.stringify(manifest.counts ?? {})}`)
if (existsSync(aside)) console.log(`  previous data kept at ${aside}`)
console.log('  start the app with `pnpm serve`')
