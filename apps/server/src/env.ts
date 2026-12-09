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
  /**
   * Licensed reference content, kept out of git: rules vaults live at
   * `<CONTENT_DIR>/systems/<system id>/rules`.
   */
  CONTENT_DIR: z.string().min(1).default('./content'),
  APP_URL: z.string().min(1).default('http://localhost:5173'),
  SESSION_SECRET: z.string().min(16).default(DEV_SECRET),
  /**
   * STUN servers for screen share, comma-separated. The Cloudflare tunnel carries
   * only HTTPS, so peers find each other through STUN; set it empty to allow
   * LAN-only sharing (no third-party server at all).
   */
  STUN_URLS: z.string().default('stun:stun.cloudflare.com:3478'),
  /** Optional TURN server you run elsewhere (coturn `use-auth-secret`), for strict networks. */
  TURN_HOST: z.string().default(''),
  TURN_SECRET: z.string().default(''),
  TURN_TTL: z.coerce.number().int().min(60).max(86_400).default(3600),
  /** Rolls and chat of sessions that ended longer ago than this are pruned at boot. */
  ROLL_RETENTION_DAYS: z.coerce.number().int().min(1).max(3650).default(90),
  /**
   * Test-only: skip rate limits for direct loopback connections (the E2E run
   * drives six browsers from 127.0.0.1). Behind the Cloudflare tunnel, real clients arrive
   * with X-Forwarded-For and are limited anyway. Preflight warns if it is set.
   */
  RATE_LIMIT_EXEMPT_LOOPBACK: z.enum(['0', '1']).default('0'),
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

if (raw.NODE_ENV === 'production') {
  const problems: string[] = []
  if (raw.SESSION_SECRET === DEV_SECRET || raw.SESSION_SECRET.length < 32) {
    problems.push('SESSION_SECRET must be a real random value of 32+ characters')
  }
  if (raw.TURN_HOST && raw.TURN_SECRET.length < 16) {
    problems.push('TURN_SECRET must be 16+ characters when TURN_HOST is set')
  }
  if (problems.length > 0) {
    console.error('Refusing to start in production:')
    for (const problem of problems) console.error(`  ${problem}`)
    console.error('Generate secrets with: openssl rand -base64 48')
    process.exit(1)
  }
}

const publicUrl = (() => {
  try {
    return new URL(raw.APP_URL)
  } catch {
    console.error(`APP_URL is not a URL: ${raw.APP_URL}`)
    process.exit(1)
  }
})()

const contentDir = path.isAbsolute(raw.CONTENT_DIR)
  ? raw.CONTENT_DIR
  : path.join(repoRoot, raw.CONTENT_DIR)
const dataDir = path.isAbsolute(raw.DATA_DIR) ? raw.DATA_DIR : path.join(repoRoot, raw.DATA_DIR)

export const env = {
  nodeEnv: raw.NODE_ENV,
  isProduction: raw.NODE_ENV === 'production',
  isTest: raw.NODE_ENV === 'test',
  host: raw.HOST,
  port: raw.PORT,
  appUrl: raw.APP_URL,
  /** Served over HTTPS (behind the Cloudflare tunnel): Secure cookies, HSTS, CSP upgrades. */
  publicHttps: publicUrl.protocol === 'https:',
  publicHost: publicUrl.host,
  rollRetentionDays: raw.ROLL_RETENTION_DAYS,
  rateLimitExemptLoopback: raw.RATE_LIMIT_EXEMPT_LOOPBACK === '1',
  sessionSecret: raw.SESSION_SECRET,
  stunUrls: raw.STUN_URLS.split(',')
    .map((url) => url.trim())
    .filter(Boolean),
  turnHost: raw.TURN_HOST,
  turnSecret: raw.TURN_SECRET,
  turnTtl: raw.TURN_TTL,
  dataDir,
  contentDir,
  dbPath: path.join(dataDir, 'vtt.db'),
  uploadsDir: path.join(dataDir, 'uploads'),
  thumbsDir: path.join(dataDir, 'thumbs'),
  tilesDir: path.join(dataDir, 'tiles'),
  webDist: path.join(repoRoot, 'apps', 'web', 'dist'),
  repoRoot,
} as const

export type Env = typeof env
