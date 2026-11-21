/**
 * Pre-flight check. Run before every session: `pnpm preflight`.
 * Exits non-zero if something required is broken.
 */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { connect } from 'node:tls'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))

try {
  process.loadEnvFile(path.join(root, '.env'))
} catch {
  /* defaults are fine for local development */
}

const port = Number(process.env.PORT ?? 3000)
const dataDir = path.resolve(root, process.env.DATA_DIR ?? './data')
const appUrl = process.env.APP_URL ?? 'http://localhost:5173'
const publicHost = (() => {
  try {
    const url = new URL(appUrl)
    return url.hostname === 'localhost' || url.hostname === '127.0.0.1' ? null : url.hostname
  } catch {
    return null
  }
})()

type Result = { ok: boolean; required: boolean; label: string; detail: string }
const results: Result[] = []
const add = (ok: boolean, required: boolean, label: string, detail: string) =>
  results.push({ ok, required, label, detail })

const icon = (r: Result) => (r.ok ? '✓' : r.required ? '✗' : '!')

async function main() {
  const major = Number(process.versions.node.split('.')[0])
  add(major >= 24, true, 'node', `v${process.versions.node} (need >= 24)`)

  try {
    mkdirSync(dataDir, { recursive: true })
    const probe = path.join(dataDir, '.preflight-probe')
    writeFileSync(probe, 'ok')
    rmSync(probe)
    add(true, true, 'data dir', `${dataDir} (writable)`)
  } catch (error) {
    add(false, true, 'data dir', `${dataDir} (${(error as Error).message})`)
  }

  const local = `http://127.0.0.1:${port}/api/health`
  try {
    const response = await fetch(local, { signal: AbortSignal.timeout(2000) })
    const body = (await response.json()) as { ok?: boolean }
    add(response.ok && body.ok === true, false, 'local API', `${local} (ok)`)
  } catch {
    add(false, false, 'local API', `${local} (not running — start the app first)`)
  }

  if (publicHost) {
    try {
      const response = await fetch(`https://${publicHost}/api/health`, {
        signal: AbortSignal.timeout(6000),
      })
      add(response.ok, true, 'public URL', `https://${publicHost} (${response.status})`)
    } catch (error) {
      add(false, true, 'public URL', `https://${publicHost} (${(error as Error).message})`)
    }

    const cert = await certificateDaysLeft(publicHost)
    add(
      cert.days === null ? false : cert.days > 3,
      true,
      'TLS certificate',
      cert.days === null ? cert.error : `${cert.days} days left`,
    )

    add(true, false, 'router ports', 'check 80, 443, 3478/udp+tcp, 5349/tcp, 49160-49200/udp')
    add(
      true,
      false,
      'TURN',
      process.env.TURN_HOST
        ? `coturn expected at ${process.env.TURN_HOST} — test screen share from a phone on mobile data`
        : 'not configured (screen share will not traverse strict NATs)',
    )
  } else {
    add(true, false, 'public URL', 'local only — set APP_URL for internet play')
  }

  let failed = false
  console.log('\nVTT preflight\n')
  for (const result of results) {
    if (!result.ok && result.required) failed = true
    console.log(`  ${icon(result)}  ${result.label.padEnd(15)} ${result.detail}`)
  }
  console.log('')
  if (failed) {
    console.log('Some required checks failed.\n')
    process.exit(1)
  }
}

function certificateDaysLeft(host: string): Promise<{ days: number | null; error: string }> {
  return new Promise((resolve) => {
    const socket = connect({ host, port: 443, servername: host, timeout: 5000 }, () => {
      const cert = socket.getPeerCertificate()
      socket.end()
      if (!cert || !cert.valid_to) {
        resolve({ days: null, error: 'no certificate returned' })
        return
      }
      const expires = new Date(cert.valid_to).getTime()
      resolve({ days: Math.floor((expires - Date.now()) / 86_400_000), error: '' })
    })
    socket.on('error', (error) => resolve({ days: null, error: error.message }))
    socket.on('timeout', () => {
      socket.destroy()
      resolve({ days: null, error: 'timeout' })
    })
  })
}

await main()
