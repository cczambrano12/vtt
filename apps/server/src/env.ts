import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'

/** Repository root, resolved from this file (apps/server/src/env.ts). */
export const repoRoot = fileURLToPath(new URL('../../..', import.meta.url))

// Node >= 20.12 can load .env natively. Missing file is fine in development.
try {
  process.loadEnvFile(path.join(repoRoot, '.env'))
} catch {
  /* no .env yet */
}

const DEV_SECRET = 'dev-only-insecure-secret-change-me'

const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  HOST: z.string().min(1).default('127.0.0.1'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  DATA_DIR: z.string().min(1).default('./data'),
  APP_URL: z.string().min(1).default('http://localhost:5173'),
  SESSION_SECRET: z.string().min(16).default(DEV_SECRET),
  TURN_HOST: z.string().default(''),
  TURN_SECRET: z.string().default(''),
  TURN_TTL: z.coerce.number().int().min(60).max(86_400).default(3600),
})

const parsed = EnvSchema.safeParse(process.env)

if (!parsed.success) {
  console.error('Invalid environment configuration:')
  for (const issue of parsed.error.issues) {
    console.error(`  ${issue.path.join('.') || '(root)'}: ${issue.message}`)
  }
  process.exit(1)
}

const raw = parsed.data

if (raw.NODE_ENV === 'production' && raw.SESSION_SECRET === DEV_SECRET) {
  console.error('Refusing to start: set SESSION_SECRET to a real random value in production.')
  process.exit(1)
}

const dataDir = path.isAbsolute(raw.DATA_DIR) ? raw.DATA_DIR : path.join(repoRoot, raw.DATA_DIR)

export const env = {
  nodeEnv: raw.NODE_ENV,
  isProduction: raw.NODE_ENV === 'production',
  isTest: raw.NODE_ENV === 'test',
  host: raw.HOST,
  port: raw.PORT,
  appUrl: raw.APP_URL,
  sessionSecret: raw.SESSION_SECRET,
  turnHost: raw.TURN_HOST,
  turnSecret: raw.TURN_SECRET,
  turnTtl: raw.TURN_TTL,
  dataDir,
  dbPath: path.join(dataDir, 'vtt.db'),
  uploadsDir: path.join(dataDir, 'uploads'),
  thumbsDir: path.join(dataDir, 'thumbs'),
  tilesDir: path.join(dataDir, 'tiles'),
  webDist: path.join(repoRoot, 'apps', 'web', 'dist'),
  repoRoot,
} as const

export type Env = typeof env
