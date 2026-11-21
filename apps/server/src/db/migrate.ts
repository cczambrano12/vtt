import { existsSync, readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { sqlite } from './client'

const migrationsDir = fileURLToPath(new URL('../../drizzle/', import.meta.url))

/**
 * Applies pending drizzle-generated SQL files in lexical order.
 * No down-migrations: restore from backup instead (see docs/05).
 */
export function runMigrations(): { applied: string[] } {
  sqlite.exec(`
    create table if not exists _migrations (
      name text primary key,
      applied_at integer not null
    )
  `)

  if (!existsSync(migrationsDir)) return { applied: [] }

  const done = new Set(
    (sqlite.prepare('select name from _migrations').all() as { name: string }[]).map((r) => r.name),
  )

  const files = readdirSync(migrationsDir)
    .filter((f) => f.endsWith('.sql'))
    .sort()

  const applied: string[] = []

  for (const file of files) {
    if (done.has(file)) continue
    const sql = readFileSync(path.join(migrationsDir, file), 'utf8')
    const apply = sqlite.transaction(() => {
      sqlite.exec(sql)
      sqlite
        .prepare('insert into _migrations (name, applied_at) values (?, ?)')
        .run(file, Date.now())
    })
    apply()
    applied.push(file)
  }

  return { applied }
}

const invokedDirectly =
  process.argv[1] !== undefined && pathToFileURL(process.argv[1]).href === import.meta.url

if (invokedDirectly) {
  const { applied } = runMigrations()
  console.log(applied.length ? `Applied: ${applied.join(', ')}` : 'Already up to date.')
  sqlite.close()
}
