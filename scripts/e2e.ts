/**
 * Two-browser acceptance run for Phase 2 (realtime table).
 *
 *   pnpm build && pnpm e2e
 *
 * Starts the production server on an ephemeral port with a throwaway data dir,
 * then drives a GM and a player through the real UI. Set CHROME_PATH to use a
 * specific Chrome/Chromium binary; otherwise a Playwright cache or bundled
 * browser is used.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { homedir, tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core'

const repoRoot = fileURLToPath(new URL('..', import.meta.url))
const PASSWORD = 'e2e table password'

function fail(message: string): never {
  console.error(`\n✗ ${message}`)
  process.exit(1)
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      if (!address || typeof address === 'string') return reject(new Error('no port'))
      server.close(() => resolve(address.port))
    })
  })
}

function chromiumCandidates(): string[] {
  const candidates: string[] = []
  if (process.env.CHROME_PATH) candidates.push(process.env.CHROME_PATH)
  try {
    candidates.push(chromium.executablePath())
  } catch {
    /* no bundled browser */
  }

  const caches = [
    path.join(homedir(), 'Library/Caches/ms-playwright'),
    path.join(homedir(), '.cache/ms-playwright'),
  ]
  for (const cache of caches) {
    if (!existsSync(cache)) continue
    const revisions = readdirSync(cache)
      .filter((name) => name.startsWith('chromium-'))
      .sort()
      .reverse()
    for (const revision of revisions) {
      const base = path.join(cache, revision)
      candidates.push(
        path.join(
          base,
          'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
        ),
        path.join(base, 'chrome-mac/Chromium.app/Contents/MacOS/Chromium'),
        path.join(base, 'chrome-linux/chrome'),
        path.join(base, 'chrome-win/chrome.exe'),
      )
    }
  }
  return candidates
}

function findChromium(): string {
  for (const candidate of chromiumCandidates()) {
    if (candidate && existsSync(candidate)) return candidate
  }
  return fail(
    'No Chromium found. Run `pnpm exec playwright-core install chromium` or set CHROME_PATH.',
  )
}

async function waitForHttp(url: string, timeoutMs = 20_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url)
      if (response.ok) return
    } catch {
      /* server not up yet */
    }
    await new Promise((resolve) => setTimeout(resolve, 120))
  }
  fail(`Server did not become healthy at ${url}`)
}

async function waitFor<T>(
  read: () => Promise<T | null | undefined>,
  label: string,
  timeoutMs = 5000,
  intervalMs = 10,
): Promise<T> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const value = await read()
    if (value !== null && value !== undefined) return value
    await new Promise((resolve) => setTimeout(resolve, intervalMs))
  }
  return fail(`Timed out waiting for ${label}`)
}

function watchConsole(page: Page, label: string, errors: string[]): void {
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(`${label} console: ${message.text()}`)
  })
  page.on('pageerror', (error) => errors.push(`${label} pageerror: ${error.message}`))
}

async function stopServer(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null) return
  child.kill('SIGTERM')
  await Promise.race([
    new Promise((resolve) => child.once('exit', resolve)),
    new Promise((resolve) => setTimeout(resolve, 3000)),
  ])
  if (child.exitCode === null) child.kill('SIGKILL')
}

async function main(): Promise<void> {
  if (!existsSync(path.join(repoRoot, 'apps/web/dist/index.html'))) {
    fail('apps/web/dist is missing. Run `pnpm build` first.')
  }

  const port = await freePort()
  const base = `http://127.0.0.1:${port}`
  const dataDir = mkdtempSync(path.join(tmpdir(), 'vtt-e2e-'))

  const server = spawn('pnpm', ['--filter', '@vtt/server', 'start'], {
    cwd: repoRoot,
    env: {
      ...process.env,
      NODE_ENV: 'test',
      HOST: '127.0.0.1',
      PORT: String(port),
      DATA_DIR: dataDir,
      APP_URL: base,
      SESSION_SECRET: 'e2e-only-session-secret-value',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  server.stderr?.on('data', (chunk: Buffer) => process.stderr.write(chunk))

  let browser: Browser | null = null
  const contexts: BrowserContext[] = []

  try {
    await waitForHttp(`${base}/api/health`)
    console.log(`• server ${base} (data ${dataDir})`)

    browser = await chromium.launch({ executablePath: findChromium(), headless: true })
    console.log('• browser launched')

    const errors: string[] = []

    // ---- GM: set up the campaign and open the table ----------------------
    const gmContext = await browser.newContext({ viewport: { width: 1280, height: 800 } })
    contexts.push(gmContext)
    const gmPage = await gmContext.newPage()
    watchConsole(gmPage, 'gm', errors)

    const setup = await gmContext.request.post(`${base}/api/auth/setup`, {
      data: { name: 'Keeper', password: PASSWORD },
    })
    if (!setup.ok()) fail(`auth setup failed: ${setup.status()} ${await setup.text()}`)

    const campaignResponse = await gmContext.request.post(`${base}/api/campaigns`, {
      data: { name: 'E2E Keep', description: 'Two-browser acceptance run.' },
    })
    if (!campaignResponse.ok()) fail(`campaign create failed: ${await campaignResponse.text()}`)
    const detail = await campaignResponse.json()
    const campaignId: string = detail.campaign.id
    const sceneId: string = detail.scenes[0].id

    const sessionResponse = await gmContext.request.post(
      `${base}/api/campaigns/${campaignId}/sessions`,
      { data: { sceneId, ttlHours: 24, maxUses: 10 } },
    )
    if (!sessionResponse.ok()) fail(`session create failed: ${await sessionResponse.text()}`)
    const sessionBody = await sessionResponse.json()
    const sessionId: string = sessionBody.session.id
    const inviteCode: string = sessionBody.invite.code

    await gmPage.goto(`${base}/s/${sessionId}`)
    await gmPage.locator('.table-screen').waitFor()
    await gmPage.locator('.table-status .conn-live').waitFor()
    console.log('• GM seated')

    // ---- GM adds a token -------------------------------------------------
    await gmPage.getByLabel('New token name').fill('Ogre')
    await gmPage.getByRole('button', { name: 'Add', exact: true }).click()
    const gmToken = gmPage.getByRole('button', { name: 'Token Ogre' })
    await gmToken.waitFor()
    console.log('• GM added a token')

    // ---- Player: join through the invite link ----------------------------
    const playerContext = await browser.newContext({ viewport: { width: 1024, height: 768 } })
    contexts.push(playerContext)
    const playerPage = await playerContext.newPage()
    watchConsole(playerPage, 'player', errors)

    await playerPage.goto(`${base}/j/${inviteCode}`)
    await playerPage.getByLabel('Your name at the table').fill('Ara')
    await playerPage.getByRole('button', { name: 'Join the table' }).click()
    await playerPage.locator('.table-screen').waitFor()
    await playerPage.locator('.table-status .conn-live').waitFor()

    const playerToken = playerPage.getByRole('button', { name: 'Token Ogre' })
    await playerToken.waitFor()
    if (!(await playerPage.locator('.member-chip').innerText()).includes('Ara')) {
      fail('player seat chip is missing')
    }
    console.log('• player joined and sees the GM token')

    // ---- Drag on the GM board, observe the player ------------------------
    const before = await playerToken.boundingBox()
    if (!before) fail('player token has no bounding box')
    const gmBox = await gmToken.boundingBox()
    if (!gmBox) fail('GM token has no bounding box')

    const startX = gmBox.x + gmBox.width / 2
    const startY = gmBox.y + gmBox.height / 2
    await gmPage.mouse.move(startX, startY)
    await gmPage.mouse.down()
    await gmPage.mouse.move(startX + 130, startY + 70, { steps: 12 })

    const movedAt = performance.now()
    await gmPage.mouse.up()

    const moved = await waitFor(async () => {
      const box = await playerToken.boundingBox()
      if (!box) return null
      return Math.abs(box.x - before.x) > 5 || Math.abs(box.y - before.y) > 5 ? box : null
    }, 'the player to see the move')
    const roundTrip = Math.round(performance.now() - movedAt)
    if (roundTrip > 150) fail(`move round-trip took ${roundTrip} ms (limit 150 ms)`)
    console.log(`• player saw the move in ${roundTrip} ms`)

    // ---- Reload: the seat and the token survive --------------------------
    await playerPage.reload()
    await playerPage.locator('.table-status .conn-live').waitFor()
    const reloadedToken = playerPage.getByRole('button', { name: 'Token Ogre' })
    await reloadedToken.waitFor()
    const afterReload = await reloadedToken.boundingBox()
    if (!afterReload) fail('token missing after reload')
    if (Math.abs(afterReload.x - moved.x) > 2 || Math.abs(afterReload.y - moved.y) > 2) {
      fail('token did not persist at the moved position')
    }
    if (!(await playerPage.locator('.member-chip').innerText()).includes('Ara')) {
      fail('player seat did not survive reload')
    }
    console.log('• player reload kept the seat and the token position')

    if (process.env.E2E_SCREENSHOTS !== '0') {
      const assets = path.join(repoRoot, 'docs/assets')
      await gmPage.screenshot({ path: path.join(assets, 'phase2-gm.png') })
      await playerPage.screenshot({ path: path.join(assets, 'phase2-player.png') })
      console.log('• screenshots written to docs/assets/phase2-*.png')
    }

    // ---- No console errors ----------------------------------------------
    await playerPage.waitForTimeout(250)
    if (errors.length > 0) fail(`browser errors:\n  ${errors.join('\n  ')}`)

    console.log('\n✓ Phase 2 acceptance passed')
  } finally {
    for (const context of contexts) await context.close().catch(() => {})
    await browser?.close().catch(() => {})
    await stopServer(server)
    rmSync(dataDir, { recursive: true, force: true })
  }
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
