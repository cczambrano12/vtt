/**
 * Backup: SQLite online backup + uploads. Safe to run while the app is live.
 * Uses the system `sqlite3` CLI (present on macOS) rather than linking a
 * second copy of better-sqlite3.
 */
import { cpSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
try {
  process.loadEnvFile(path.join(root, '.env'))
} catch {
  /* defaults */
}

const dataDir = path.resolve(root, process.env.DATA_DIR ?? './data')
const dbPath = path.join(dataDir, 'vtt.db')
const uploads = path.join(dataDir, 'uploads')

if (!existsSync(dbPath)) {
  console.error(`No database at ${dbPath}`)
  process.exit(1)
}

const stamp = new Date().toISOString().replaceAll(':', '-').replace(/\..+$/, '')
const dest = path.join(root, 'backups', stamp)
mkdirSync(dest, { recursive: true })

const result = spawnSync('sqlite3', [dbPath, `.backup '${path.join(dest, 'vtt.db')}'`], {
  stdio: 'inherit',
})
if (result.status !== 0) {
  console.error('sqlite3 backup failed (is the sqlite3 CLI installed?)')
  process.exit(1)
}

if (existsSync(uploads)) {
  cpSync(uploads, path.join(dest, 'uploads'), { recursive: true })
}

writeFileSync(
  path.join(dest, 'manifest.json'),
  JSON.stringify(
    {
      createdAt: new Date().toISOString(),
      node: process.versions.node,
      dataDir,
      includesUploads: existsSync(uploads),
    },
    null,
    2,
  ),
)

console.log(`Backup written to ${dest}`)
