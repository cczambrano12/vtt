import { mkdirSync } from 'node:fs'
import Database from 'better-sqlite3'
import { drizzle } from 'drizzle-orm/better-sqlite3'
import { env } from '../env'
import * as schema from './schema'

mkdirSync(env.dataDir, { recursive: true })
mkdirSync(env.uploadsDir, { recursive: true })
mkdirSync(env.thumbsDir, { recursive: true })
mkdirSync(env.tilesDir, { recursive: true })

export const sqlite = new Database(env.dbPath)

// WAL keeps readers non-blocking; NORMAL is crash-safe for our workload.
sqlite.pragma('journal_mode = WAL')
sqlite.pragma('synchronous = NORMAL')
sqlite.pragma('foreign_keys = ON')
sqlite.pragma('busy_timeout = 5000')

export const db = drizzle(sqlite, { schema })

export type Db = typeof db
