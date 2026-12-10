/**
 * Restore drill: `pnpm drill`. Proves, in a throwaway directory, that a backup
 * taken while the table is live can be restored and played from:
 *
 *   start → GM, campaign, map, session, player, token, roll → backup (live)
 *   → more changes → stop → restore → start → the pre-backup state is back,
 *   the map file is served, the GM login and the player's seat still work.
 *
 * Runs the real scripts (`backup.ts`, `restore.ts`) against a real server.
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { io, type Socket } from 'socket.io-client'

const root = fileURLToPath(new URL('..', import.meta.url))
const work = mkdtempSync(path.join(tmpdir(), 'vtt-drill-'))
const dataDir = path.join(work, 'data')
const backupDir = path.join(work, 'backups')
const started = Date.now()

/** 1×1 PNG: enough for sharp to validate, re-encode and thumbnail. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
)

const step = (message: string) =>
  console.log(`• ${message} (${((Date.now() - started) / 1000).toFixed(1)} s)`)
const fail = (message: string): never => {
  throw new Error(message)
}

function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const server = createServer()
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address ? address.port : 0
      server.close(() => resolve(port))
    })
  })
}

const port = await freePort()
const base = `http://127.0.0.1:${port}`
const env = {
  ...process.env,
  NODE_ENV: 'production',
  HOST: '127.0.0.1',
  PORT: String(port),
  DATA_DIR: dataDir,
  BACKUP_DIR: backupDir,
  APP_URL: base,
  SESSION_SECRET: 'drill-session-secret-that-is-long-enough-1234567890',
}

let server: ChildProcess | null = null

async function startServer(): Promise<void> {
  server = spawn('pnpm', ['--filter', '@vtt/server', 'start'], { cwd: root, env, stdio: 'ignore' })
  const deadline = Date.now() + 20_000
  while (Date.now() < deadline) {
    try {
      if ((await fetch(`${base}/api/health`)).ok) return
    } catch {
      /* booting */
    }
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
  fail('server did not start')
}

async function stopServer(): Promise<void> {
  const child = server
  server = null
  if (!child || child.exitCode !== null) return
  await new Promise<void>((resolve) => {
    child.once('exit', () => resolve())
    child.kill('SIGTERM')
    setTimeout(() => child.kill('SIGKILL'), 5000)
  })
}

function run(script: string, args: string[]): string {
  const result = spawnSync('pnpm', ['exec', 'tsx', path.join('scripts', script), ...args], {
    cwd: root,
    env,
    encoding: 'utf8',
  })
  if (result.status !== 0) fail(`${script} failed:\n${result.stderr}${result.stdout}`)
  return result.stdout
}

async function json<T>(response: Response): Promise<T> {
  if (!response.ok) fail(`${response.url} → ${response.status} ${await response.text()}`)
  return (await response.json()) as T
}

function gmSocket(cookie: string, sessionId: string): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = io(base, {
      transports: ['websocket'],
      reconnection: false,
      auth: { sessionId },
      extraHeaders: { cookie },
    })
    socket.once('snapshot', () => resolve(socket))
    socket.once('connect_error', reject)
  })
}

const once = <T>(socket: Socket, event: string) =>
  new Promise<T>((resolve) => socket.once(event, (payload: T) => resolve(payload)))

const token = (name: string) => ({
  token: {
    name,
    kind: 'pc',
    assetId: null,
    x: 300,
    y: 300,
    w: 90,
    h: 90,
    rotation: 0,
    z: 0,
    locked: false,
    ownerMemberId: null,
    stats: {},
    conditions: [],
    light: null,
  },
})

try {
  await startServer()
  step('server started on a fresh data directory (production mode)')

  const setup = await fetch(`${base}/api/auth/setup`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'Keeper', password: 'drill password 1234' }),
  })
  await json(setup)
  const cookie = (setup.headers.get('set-cookie') ?? '').split(';')[0]!
  const headers = { cookie, 'content-type': 'application/json' }

  const { campaign, scenes } = await json<{ campaign: { id: string }; scenes: { id: string }[] }>(
    await fetch(`${base}/api/campaigns`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ name: 'Drill Keep', description: 'restore drill' }),
    }),
  )
  const form = new FormData()
  form.append('file', new Blob([PNG], { type: 'image/png' }), 'map.png')
  const { asset } = await json<{ asset: { id: string } }>(
    await fetch(`${base}/api/campaigns/${campaign.id}/assets?kind=map`, {
      method: 'POST',
      headers: { cookie },
      body: form,
    }),
  )
  const created = await json<{ session: { id: string }; invite: { code: string } }>(
    await fetch(`${base}/api/campaigns/${campaign.id}/sessions`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ sceneId: scenes[0]!.id, ttlHours: 24, maxUses: 10 }),
    }),
  )
  const sessionId = created.session.id
  const joined = await json<{ member: { id: string } }>(
    await fetch(`${base}/api/join/${created.invite.code}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ displayName: 'Ara', guestKey: 'guest-drill-0001' }),
    }),
  )

  const gm = await gmSocket(cookie, sessionId)
  const added = once<{ rev: number }>(gm, 'patch')
  gm.emit('token:add', token('Before backup'))
  const revAtBackup = (await added).rev
  const rolled = once<{ roll: { id: string; total: number } }>(gm, 'roll:result')
  gm.emit('roll:request', {
    requestId: 'req_drill_00000001',
    formula: '2d20kh1',
    secret: false,
    label: '',
  })
  const roll = (await rolled).roll
  step(`table is live: map ${asset.id}, token at rev ${revAtBackup}, roll ${roll.total}`)

  // Backup while the server is running and the socket is open.
  const backupOut = run('backup.ts', ['--kind', 'pre-session'])
  step(`backup taken live: ${backupOut.trim().split('\n')[0]}`)

  const after = once(gm, 'patch')
  gm.emit('token:add', token('After backup'))
  await after
  gm.disconnect()
  await stopServer()
  step('changed the table after the backup, then stopped the server')

  const restoreOut = run('restore.ts', ['latest'])
  step(`restored: ${restoreOut.trim().split('\n')[0]}`)

  await startServer()
  // The GM cookie survives: login sessions live in the restored database.
  const session = await json<{ campaign: { name: string } }>(
    await fetch(`${base}/api/sessions/${sessionId}`, { headers: { cookie } }),
  )
  if (session.campaign.name !== 'Drill Keep') fail('campaign did not come back')
  const file = await fetch(`${base}/api/assets/${asset.id}/file`, { headers: { cookie } })
  if (!file.ok || (await file.arrayBuffer()).byteLength === 0) fail('map file is not served')

  const back = await new Promise<{
    rev: number
    tokens: { name: string }[]
    recentRolls: { id: string }[]
  }>((resolve, reject) => {
    const socket = io(base, {
      transports: ['websocket'],
      reconnection: false,
      auth: { sessionId },
      extraHeaders: { cookie },
    })
    socket.once('snapshot', (snapshot) => {
      socket.disconnect()
      resolve(snapshot)
    })
    socket.once('connect_error', reject)
  })
  // Joining gave Ara a token of their own before the backup, so it comes back too.
  const names = back.tokens.map((entry) => entry.name).sort()
  if (names.join() !== 'Ara,Before backup')
    fail(`expected only the pre-backup tokens (Ara, Before backup), got ${names.join(', ')}`)
  if (back.rev !== revAtBackup) fail(`rev ${back.rev} after restore, expected ${revAtBackup}`)
  if (!back.recentRolls.some((entry) => entry.id === roll.id)) fail('the roll did not come back')

  const rejoin = await json<{ member: { id: string } }>(
    await fetch(`${base}/api/join/${created.invite.code}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ displayName: 'Ara', guestKey: 'guest-drill-0001' }),
    }),
  )
  if (rejoin.member.id !== joined.member.id) fail('the player got a new seat after the restore')
  step('after restore: campaign, map file, GM login, token, rev, roll and the player seat are back')

  console.log(`\n✓ Restore drill passed in ${((Date.now() - started) / 1000).toFixed(1)} s`)
} catch (error) {
  console.error(`\n✗ Restore drill failed: ${(error as Error).message}`)
  process.exitCode = 1
} finally {
  await stopServer()
  rmSync(work, { recursive: true, force: true })
}
