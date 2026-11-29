/**
 * Pre-flight check: run before every session (`pnpm preflight`, or
 * `pnpm preflight --local` to skip the internet-facing checks).
 *
 * Exits non-zero when anything required is broken. Each line says what was
 * checked and, when it failed, what to do about it.
 */
import { spawnSync } from 'node:child_process'
import { resolve4 } from 'node:dns/promises'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statfsSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'
import { isIP } from 'node:net'
import { connect } from 'node:tls'
import { fileURLToPath } from 'node:url'
import { turnCredentials } from '../apps/server/src/lib/turn-credentials'
import { stunBinding, turnAllocate } from './lib/stun'

const root = fileURLToPath(new URL('..', import.meta.url))
const envFile = path.join(root, '.env')
const localOnly = process.argv.includes('--local')

try {
  process.loadEnvFile(envFile)
} catch {
  /* reported below */
}

const DEV_SECRET = 'dev-only-insecure-secret-change-me'
const env = process.env
const production = env.NODE_ENV === 'production'
const port = Number(env.PORT ?? 3000)
const dataDir = path.resolve(root, env.DATA_DIR ?? './data')
const dbPath = path.join(dataDir, 'vtt.db')
const appUrl = env.APP_URL ?? 'http://localhost:5173'
const publicUrl = (() => {
  try {
    const url = new URL(appUrl)
    return ['localhost', '127.0.0.1', '::1'].includes(url.hostname) ? null : url
  } catch {
    return null
  }
})()

type Level = 'ok' | 'warn' | 'fail' | 'info'
const results: { level: Level; label: string; detail: string }[] = []
const add = (level: Level, label: string, detail: string) => results.push({ level, label, detail })
const ICON: Record<Level, string> = { ok: '✓', warn: '!', fail: '✗', info: '·' }

async function main() {
  /* ------------------------------ machine ------------------------------ */
  const major = Number(process.versions.node.split('.')[0])
  add(major >= 24 ? 'ok' : 'fail', 'node', `v${process.versions.node} (need 24+)`)

  /* ---------------------------- configuration ---------------------------- */
  if (!existsSync(envFile)) {
    add(publicUrl ? 'fail' : 'warn', '.env', 'missing — run `pnpm public`')
  } else if (process.platform !== 'win32') {
    const mode = statSync(envFile).mode & 0o777
    add(
      mode & 0o077 ? 'warn' : 'ok',
      '.env',
      mode & 0o077 ? `mode ${mode.toString(8)}; run \`chmod 600 .env\`` : 'present, mode 600',
    )
  }

  if (production) {
    const secret = env.SESSION_SECRET ?? ''
    add(
      secret === DEV_SECRET || secret.length < 32 ? 'fail' : 'ok',
      'session secret',
      secret.length >= 32 && secret !== DEV_SECRET ? `${secret.length} chars` : 'weak or default',
    )
    if (env.RATE_LIMIT_EXEMPT_LOOPBACK === '1') {
      add('fail', 'rate limits', 'RATE_LIMIT_EXEMPT_LOOPBACK is a test-only switch; remove it')
    }
  } else if (publicUrl) {
    add(
      'warn',
      'NODE_ENV',
      `${env.NODE_ENV ?? 'unset'}: set NODE_ENV=production for internet play (CSP, logging)`,
    )
  }
  if (publicUrl && publicUrl.protocol !== 'https:') {
    add('fail', 'APP_URL', `${appUrl} must be the https:// tunnel address for internet play`)
  }

  /* -------------------------------- data -------------------------------- */
  try {
    mkdirSync(dataDir, { recursive: true })
    const probe = path.join(dataDir, '.preflight-probe')
    writeFileSync(probe, 'ok')
    rmSync(probe)
    const fs = statfsSync(dataDir)
    const freeGb = (fs.bavail * fs.bsize) / 1024 ** 3
    add(
      freeGb < 0.5 ? 'fail' : freeGb < 5 ? 'warn' : 'ok',
      'data dir',
      `${dataDir} (writable, ${freeGb.toFixed(1)} GB free${freeGb < 5 ? '; keep 5 GB' : ''})`,
    )
  } catch (error) {
    add('fail', 'data dir', `${dataDir} (${(error as Error).message})`)
  }

  if (existsSync(dbPath)) {
    const query = (sql: string) =>
      // Not -readonly: a WAL database whose -shm file does not exist yet cannot be
      // opened read-only. quick_check and a select do not write.
      spawnSync('sqlite3', [dbPath, sql], { encoding: 'utf8' })
    const check = query('PRAGMA quick_check;')
    if (!check.error && check.status !== 0) {
      add('fail', 'database', `sqlite3 could not open ${dbPath}: ${check.stderr.trim()}`)
    } else if (check.error) {
      add('warn', 'database', 'sqlite3 CLI not found; skipped the integrity check')
    } else {
      add(
        check.stdout.trim() === 'ok' ? 'ok' : 'fail',
        'database',
        `quick_check: ${check.stdout.trim()}`,
      )
      const applied = new Set(query('select name from _migrations;').stdout.trim().split('\n'))
      const files = readdirSync(path.join(root, 'apps/server/drizzle')).filter((f) =>
        f.endsWith('.sql'),
      )
      const pending = files.filter((file) => !applied.has(file))
      add(
        pending.length ? 'warn' : 'ok',
        'migrations',
        pending.length
          ? `${pending.length} pending (applied on next start)`
          : `${files.length} applied`,
      )
    }
  } else {
    add('info', 'database', 'not created yet (first start creates it)')
  }

  const backupsDir = path.join(root, 'backups')
  const backups = existsSync(backupsDir)
    ? readdirSync(backupsDir).filter((name) =>
        existsSync(path.join(backupsDir, name, 'manifest.json')),
      )
    : []
  const newest = backups
    .map((name) => statSync(path.join(backupsDir, name, 'manifest.json')).mtimeMs)
    .sort((a, b) => b - a)[0]
  const ageDays = newest ? (Date.now() - newest) / 86_400_000 : null
  add(
    ageDays === null || ageDays > 7 ? 'warn' : 'ok',
    'backups',
    ageDays === null
      ? 'none yet — run `pnpm backup --kind pre-session`'
      : `${backups.length} kept, newest ${ageDays < 1 ? 'today' : `${Math.floor(ageDays)} day(s) ago`}`,
  )

  /* ------------------------------- the app ------------------------------- */
  let localInstance: string | null = null
  const local = `http://127.0.0.1:${port}/api/health`
  try {
    const response = await fetch(local, { signal: AbortSignal.timeout(2000) })
    const body = (await response.json()) as { ok?: boolean; instance?: string }
    localInstance = body.instance ?? null
    add(
      response.ok && body.ok ? 'ok' : 'fail',
      'local API',
      `${local} (db ${body.ok ? 'ok' : 'down'})`,
    )
  } catch {
    add(
      publicUrl && !localOnly ? 'fail' : 'warn',
      'local API',
      `${local} not running — start it with \`pnpm serve\``,
    )
  }

  /* ------------------------------ internet ------------------------------- */
  if (publicUrl && !localOnly) {
    await publicChecks(publicUrl, localInstance)
  } else if (!publicUrl) {
    add('info', 'public URL', 'local only — set APP_URL to your https:// name for internet play')
  }

  if (!localOnly) await stunCheck()

  if (env.TURN_HOST && !localOnly) {
    await turnChecks(env.TURN_HOST, env.TURN_SECRET ?? '')
  } else if (!env.TURN_HOST) {
    add('info', 'TURN', 'none (optional): players on strict networks cannot see screen share')
  }

  if (publicUrl) {
    add('info', 'last step', 'open the invite on a phone over mobile data, and try a screen share')
  }

  /* ------------------------------- report -------------------------------- */
  console.log(`\nVTT preflight${localOnly ? ' (local)' : ''}\n`)
  for (const result of results) {
    console.log(`  ${ICON[result.level]}  ${result.label.padEnd(16)} ${result.detail}`)
  }
  const failed = results.filter((result) => result.level === 'fail').length
  const warned = results.filter((result) => result.level === 'warn').length
  console.log(
    `\n${failed ? `${failed} failed` : 'All required checks passed'}${warned ? `, ${warned} warning(s)` : ''}.\n`,
  )
  if (failed) process.exit(1)
}

async function publicChecks(url: URL, localInstance: string | null) {
  const host = url.hostname
  if (host.endsWith('.trycloudflare.com')) tunnelCheck(host)

  try {
    const response = await fetch(new URL('/api/health', url), { signal: AbortSignal.timeout(8000) })
    const body = (await response.json()) as { instance?: string }
    if (!response.ok) {
      add('fail', 'public URL', `${url.origin} answered ${response.status}`)
    } else if (localInstance && body.instance !== localInstance) {
      add('fail', 'public URL', `${url.origin} reaches a different server than this laptop`)
    } else {
      add(
        'ok',
        'public URL',
        `${url.origin} reaches this app${localInstance ? ' (instance matches)' : ''}`,
      )
    }
    const hsts = response.headers.get('strict-transport-security')
    const csp = response.headers.get('content-security-policy')
    add(
      hsts && csp ? 'ok' : 'warn',
      'headers',
      [
        hsts ? 'HSTS' : 'no HSTS (is APP_URL https://?)',
        csp ? 'CSP' : 'no CSP (NODE_ENV=production?)',
      ].join(', '),
    )
  } catch (error) {
    add(
      'fail',
      'public URL',
      `${url.origin} (${(error as Error).message}); check \`pnpm public status\``,
    )
  }

  const cert = await certificateDaysLeft(host)
  add(
    cert.days === null || cert.days <= 1 ? 'fail' : cert.days <= 7 ? 'warn' : 'ok',
    'TLS certificate',
    cert.days === null
      ? cert.error
      : `${cert.days} days left${cert.days <= 7 ? '; Cloudflare renews it' : ''}`,
  )
}

/**
 * The quick tunnel: cloudflared must be running, and APP_URL must hold the
 * address it printed last (scripts/tunnel.sh keeps them in step).
 */
function tunnelCheck(host: string) {
  const running = spawnSync('pgrep', ['-f', 'cloudflared tunnel'], { encoding: 'utf8' })
  if (running.status !== 0) {
    add('fail', 'tunnel', 'cloudflared is not running — run `pnpm public`')
    return
  }
  const logFile = path.join(root, 'logs/tunnel.log')
  const log = existsSync(logFile) ? readFileSync(logFile, 'utf8') : ''
  const latest = log.match(/https:\/\/(?!api\.)[a-z0-9-]+\.trycloudflare\.com/g)?.at(-1)
  if (latest && latest !== `https://${host}`) {
    add(
      'fail',
      'tunnel',
      `running at ${latest}, but APP_URL is https://${host}; run \`pnpm public\``,
    )
  } else {
    add('ok', 'tunnel', `cloudflared running for https://${host}`)
  }
}

/** The STUN server screen share uses to find a path between GM and players. */
async function stunCheck() {
  const first = (env.STUN_URLS ?? 'stun:stun.cloudflare.com:3478').split(',')[0]?.trim()
  if (!first) {
    add('warn', 'STUN', 'STUN_URLS is empty: screen share works on your LAN only')
    return
  }
  const match = /^stun:([^:]+)(?::(\d+))?$/.exec(first)
  if (!match) {
    add('warn', 'STUN', `cannot check ${first} (expected stun:host:port)`)
    return
  }
  const [, stunHost, stunPort] = match
  try {
    const binding = await stunBinding(stunHost!, Number(stunPort ?? 3478), 3000)
    add('ok', 'STUN', `${first} answered in ${binding.rttMs} ms (screen share can reach players)`)
  } catch (error) {
    add('warn', 'STUN', `${first}: ${(error as Error).message}; remote screen share may fail`)
  }
}

async function turnChecks(host: string, secret: string) {
  try {
    const binding = await stunBinding(host, 3478, 3000)
    add(
      'ok',
      'STUN 3478/udp',
      `answered in ${binding.rttMs} ms; public address ${binding.mapped?.address ?? '?'}`,
    )
  } catch (error) {
    add(
      'fail',
      'STUN 3478/udp',
      `${(error as Error).message}; is your TURN server running and reachable on 3478/udp?`,
    )
    return
  }

  const tls = await tlsReachable(host, 5349)
  add(
    tls ? 'ok' : 'warn',
    'TURN 5349/tls',
    tls ? 'reachable' : 'unreachable (strict networks will fail)',
  )

  if (secret.length < 16) {
    add('fail', 'TURN auth', 'TURN_SECRET is missing or shorter than 16 characters')
    return
  }
  try {
    // The exact credentials /api/turn would mint, so a pass here means browsers will pass too.
    const { username, credential } = turnCredentials(secret, 'preflight', 600)
    const allocation = await turnAllocate(host, 3478, username, credential, 4000)
    // The relay address coturn hands out must be the public one, or remote
    // players get a LAN address they cannot reach.
    const expected = await resolve4(host).catch(() => [] as string[])
    const relayed = allocation.relayed?.address
    if (relayed && expected.length && !expected.includes(relayed)) {
      add(
        'fail',
        'TURN relay',
        `the TURN server advertises ${relayed}, but ${host} is ${expected.join(', ')}; check its external-ip`,
      )
    }
    add(
      'ok',
      'TURN auth',
      `relay allocated${allocation.relayed ? ` at ${allocation.relayed.address}:${allocation.relayed.port}` : ''} (secret matches the TURN server)`,
    )
  } catch (error) {
    add('fail', 'TURN auth', (error as Error).message)
  }
}

/** SNI only for names: Node refuses an IP address as TLS servername. */
const sni = (host: string) => (isIP(host) ? {} : { servername: host })

function certificateDaysLeft(host: string): Promise<{ days: number | null; error: string }> {
  return new Promise((done) => {
    const socket = connect({ host, port: 443, ...sni(host), timeout: 5000 }, () => {
      const cert = socket.getPeerCertificate()
      socket.end()
      if (!cert?.valid_to) {
        done({ days: null, error: 'no certificate returned' })
        return
      }
      done({
        days: Math.floor((new Date(cert.valid_to).getTime() - Date.now()) / 86_400_000),
        error: '',
      })
    })
    socket.on('error', (error) => done({ days: null, error: error.message }))
    socket.on('timeout', () => {
      socket.destroy()
      done({ days: null, error: 'timeout on 443' })
    })
  })
}

function tlsReachable(host: string, port: number): Promise<boolean> {
  return new Promise((done) => {
    const socket = connect({ host, port, ...sni(host), timeout: 4000 }, () => {
      socket.end()
      done(true)
    })
    socket.on('error', () => done(false))
    socket.on('timeout', () => {
      socket.destroy()
      done(false)
    })
  })
}

await main()
