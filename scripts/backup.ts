/**
 * Backup: `pnpm backup [--kind nightly|pre-session|manual] [--keep-nightly 14]`.
 *
 * Safe while the app is running: the database is copied with SQLite's online
 * backup (via the `sqlite3` CLI, present on macOS) and the copy is integrity
 * checked. Asset files are content-addressed and never rewritten, so they are
 * hard-linked (instant, no extra disk) with a copy fallback across volumes.
 *
 * Retention: the newest N nightly backups are kept; pre-session and manual
 * backups are never deleted automatically.
 */
import { spawnSync } from 'node:child_process'
import {
  copyFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
try {
  process.loadEnvFile(path.join(root, '.env'))
} catch {
  /* defaults */
}

const KINDS = ['nightly', 'pre-session', 'manual'] as const
type Kind = (typeof KINDS)[number]
const FILE_DIRS = ['uploads', 'thumbs', 'tiles'] as const

const arg = (name: string) => {
  const index = process.argv.indexOf(`--${name}`)
  return index >= 0 ? process.argv[index + 1] : undefined
}
const kind = (arg('kind') ?? 'manual') as Kind
if (!KINDS.includes(kind)) {
  console.error(`--kind must be one of ${KINDS.join(', ')}`)
  process.exit(1)
}
const keepNightly = Number(arg('keep-nightly') ?? 14)

const dataDir = path.resolve(root, process.env.DATA_DIR ?? './data')
const backupsDir = path.resolve(root, process.env.BACKUP_DIR ?? './backups')
const dbPath = path.join(dataDir, 'vtt.db')

if (!existsSync(dbPath)) {
  console.error(`No database at ${dbPath}`)
  process.exit(1)
}

const sqlite = (db: string, sql: string) => {
  const result = spawnSync('sqlite3', [db, sql], { encoding: 'utf8' })
  if (result.error) {
    console.error(
      'The sqlite3 CLI is required (it ships with macOS; `brew install sqlite` elsewhere).',
    )
    process.exit(1)
  }
  if (result.status !== 0)
    throw new Error(result.stderr.trim() || `sqlite3 exited ${result.status}`)
  return result.stdout.trim()
}

const started = Date.now()
const stamp = new Date().toISOString().replaceAll(':', '-').replace(/\..+$/, '')
const name = `${stamp}-${kind}`
const dest = path.join(backupsDir, name)
mkdirSync(dest, { recursive: true })

try {
  const copy = path.join(dest, 'vtt.db')
  sqlite(dbPath, `.backup '${copy.replaceAll("'", "''")}'`)
  const integrity = sqlite(copy, 'PRAGMA integrity_check;')
  if (integrity !== 'ok') throw new Error(`integrity_check on the copy: ${integrity}`)

  let files = 0
  let linked = 0
  let bytes = 0
  for (const dir of FILE_DIRS) {
    const source = path.join(dataDir, dir)
    if (!existsSync(source)) continue
    const target = path.join(dest, dir)
    mkdirSync(target, { recursive: true })
    for (const entry of readdirSync(source, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue
      const from = path.join(entry.parentPath, entry.name)
      const to = path.join(target, path.relative(source, from))
      mkdirSync(path.dirname(to), { recursive: true })
      try {
        linkSync(from, to)
        linked += 1
      } catch {
        copyFileSync(from, to)
      }
      files += 1
      bytes += statSync(from).size
    }
  }

  const count = (table: string) => Number(sqlite(copy, `select count(*) from ${table};`))
  const manifest = {
    name,
    kind,
    createdAt: new Date().toISOString(),
    appVersion: (
      JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')) as { version: string }
    ).version,
    node: process.versions.node,
    dataDir,
    migrations: sqlite(copy, 'select name from _migrations order by name;')
      .split('\n')
      .filter(Boolean),
    counts: {
      campaigns: count('campaigns'),
      scenes: count('scenes'),
      assets: count('assets'),
      sessions: count('sessions'),
      tokens: count('tokens'),
      walls: count('walls'),
      rolls: count('rolls'),
    },
    files: { count: files, hardLinked: linked, bytes },
    dbBytes: statSync(copy).size,
  }
  writeFileSync(path.join(dest, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`)

  // Retention applies to nightly backups only.
  const nightly = readdirSync(backupsDir)
    .filter((entry) => entry.endsWith('-nightly'))
    .sort()
  const expired = nightly.slice(0, Math.max(0, nightly.length - keepNightly))
  for (const old of expired) rmSync(path.join(backupsDir, old), { recursive: true, force: true })

  const seconds = ((Date.now() - started) / 1000).toFixed(1)
  console.log(`Backup ${name} written to ${dest} in ${seconds} s`)
  console.log(
    `  database ${(manifest.dbBytes / 1024).toFixed(0)} KB (integrity ok), ${files} files ` +
      `(${linked} hard-linked, ${(bytes / 1024 / 1024).toFixed(1)} MB), ` +
      `${manifest.counts.campaigns} campaigns, ${manifest.counts.sessions} sessions`,
  )
  if (expired.length)
    console.log(`  removed ${expired.length} nightly backup(s) beyond ${keepNightly}`)
} catch (error) {
  rmSync(dest, { recursive: true, force: true })
  console.error(`Backup failed: ${(error as Error).message}`)
  process.exit(1)
}
