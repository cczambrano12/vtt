/**
 * Two-browser acceptance run for Phase 3 (map, grid, tokens).
 *
 *   pnpm build && pnpm e2e
 *
 * Starts the production server on an ephemeral port with a throwaway data dir,
 * then drives a GM and a player through the real UI. The map, tokens, grid and
 * input all live in a Pixi canvas, so the run uses the opt-in `?debug=1` bridge
 * for things the DOM cannot address (token centres, camera, frame rate). Every
 * user action itself goes through real mouse/keyboard events.
 *
 * Set CHROME_PATH to use a specific Chrome/Chromium binary; otherwise a
 * Playwright cache or bundled browser is used.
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
const GRID_SIZE = 100
const MAP_WIDTH = 6000
const MAP_HEIGHT = 3500

/* --------------------------- debug bridge types --------------------------- */

type Vec = { x: number; y: number }

type DebugToken = {
  id: string
  name: string
  kind: string
  x: number
  y: number
  w: number
  h: number
  z: number
  locked: boolean
  ownerMemberId: string | null
  conditions: string[]
}

type DebugScene = {
  id: string
  name: string
  gridType: 'square' | 'hex' | 'none'
  gridSize: number
  offsetX: number
  offsetY: number
  width: number
  height: number
  mapAssetId: string | null
}

type DebugMember = { id: string; role: string; displayName: string }

type DebugState = {
  rev: number
  status: string
  isGm: boolean
  selfMemberId: string | null
  scene: DebugScene | null
  tokens: Record<string, DebugToken>
  members: Record<string, DebugMember>
  selectedTokenIds: string[]
}

type Camera = { x: number; y: number; scale: number }
type Perf = { fps: number; frames: number; tokens: number; textures: number; dpr: number }

declare global {
  interface Window {
    __vtt?: {
      ready(): boolean
      state(): DebugState
      camera(): Camera
      setCamera(x: number, y: number, scale?: number): void
      fit(): void
      zoom(factor: number): void
      tokenScreen(id: string): Vec | null
      tokenClient(id: string): Vec | null
      screenSize(): { width: number; height: number }
      perf(): Perf
      bench(frames?: number): { ms: number; fps: number; frames: number }
      tool(tool: 'select' | 'measure'): void
      select(ids: string[]): void
      addToken(name: string, overrides?: Record<string, unknown>): void
      clearMeasure(): void
      send(name: string, payload: unknown): boolean
    }
  }
}

/* --------------------------------- helpers -------------------------------- */

function fail(message: string): never {
  console.error(`\n✗ ${message}`)
  process.exit(1)
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) fail(message)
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
  intervalMs = 20,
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

/**
 * Functions passed to `page.evaluate` are transpiled by tsx, which injects
 * esbuild's `__name()` helper into named inner functions. The browser has no
 * such helper, so install a no-op before any page script runs.
 */
async function installTranspileShim(context: BrowserContext): Promise<void> {
  await context.addInitScript({
    content: 'globalThis.__name = globalThis.__name || ((value) => value);',
  })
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

/* ------------------------------ canvas helpers ---------------------------- */

async function readState(page: Page): Promise<DebugState | null> {
  return page.evaluate(() => {
    const vtt = window.__vtt
    if (!vtt?.ready()) return null
    const state = vtt.state()
    return {
      rev: state.rev,
      status: state.status,
      isGm: state.isGm,
      selfMemberId: state.selfMemberId,
      scene: state.scene,
      tokens: state.tokens,
      members: state.members,
      selectedTokenIds: state.selectedTokenIds,
    }
  })
}

/**
 * Waits until `expression` is truthy. The expression body may use `s` (a
 * serializable projection of the table store) and `vtt` (the debug bridge).
 */
async function waitForState(
  page: Page,
  expression: string,
  label: string,
  timeoutMs = 10_000,
): Promise<void> {
  try {
    await page.waitForFunction(
      (source: string) => {
        const vtt = window.__vtt
        if (!vtt?.ready()) return false
        const state = vtt.state()
        try {
          const check = new Function('s', 'vtt', `return (${source})`)
          return Boolean(check(state, vtt))
        } catch {
          return false
        }
      },
      expression,
      { timeout: timeoutMs, polling: 50 },
    )
  } catch {
    fail(`Timed out waiting for ${label}`)
  }
}

async function waitReady(page: Page, label: string): Promise<void> {
  try {
    await page.waitForFunction(() => window.__vtt?.ready() === true, undefined, {
      timeout: 20_000,
      polling: 100,
    })
  } catch {
    fail(`${label}: the canvas stage never became ready`)
  }
}

function tokenNamed(state: DebugState, name: string): DebugToken | undefined {
  return Object.values(state.tokens).find((token) => token.name === name)
}

async function requireToken(page: Page, name: string): Promise<DebugToken> {
  return waitFor(async () => {
    const state = await readState(page)
    return state ? (tokenNamed(state, name) ?? null) : null
  }, `token ${name}`)
}

async function canvasPoint(page: Page, point: Vec): Promise<Vec> {
  const result = await page.evaluate((world) => {
    const canvas = document.querySelector('.vtt-stage canvas')
    const vtt = window.__vtt
    if (!(canvas instanceof HTMLCanvasElement) || !vtt) return null
    const rect = canvas.getBoundingClientRect()
    const camera = vtt.camera()
    return {
      x: rect.left + world.x * camera.scale + camera.x,
      y: rect.top + world.y * camera.scale + camera.y,
    }
  }, point)
  if (!result) fail('canvas is not mounted')
  return result
}

async function canvasRect(
  page: Page,
): Promise<{ left: number; top: number; width: number; height: number }> {
  return waitFor(
    () =>
      page.evaluate(() => {
        const canvas = document.querySelector('.vtt-stage canvas')
        if (!(canvas instanceof HTMLCanvasElement)) return null
        const rect = canvas.getBoundingClientRect()
        return { left: rect.left, top: rect.top, width: rect.width, height: rect.height }
      }),
    'the stage canvas',
  )
}

async function tokenCenter(page: Page, id: string): Promise<Vec> {
  return waitFor(
    () => page.evaluate((tokenId) => window.__vtt?.tokenClient(tokenId) ?? null, id),
    `token ${id} on screen`,
  )
}

async function drag(page: Page, from: Vec, to: Vec, steps = 14): Promise<void> {
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(to.x, to.y, { steps })
  await page.mouse.up()
}

/* ----------------------------------- main --------------------------------- */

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

    browser = await chromium.launch({
      executablePath: findChromium(),
      headless: true,
    })
    const errors: string[] = []
    console.log('• browser launched')

    /* --------------------------- GM: campaign + seat ---------------------- */

    const gmContext = await browser.newContext({ viewport: { width: 1440, height: 900 } })
    contexts.push(gmContext)
    await installTranspileShim(gmContext)
    const gmPage = await gmContext.newPage()
    watchConsole(gmPage, 'gm', errors)

    const setup = await gmContext.request.post(`${base}/api/auth/setup`, {
      data: { name: 'Keeper', password: PASSWORD },
    })
    if (!setup.ok()) fail(`auth setup failed: ${setup.status()} ${await setup.text()}`)

    const campaignResponse = await gmContext.request.post(`${base}/api/campaigns`, {
      data: { name: 'E2E Keep', description: 'Phase 3 canvas acceptance run.' },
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

    await gmPage.goto(`${base}/s/${sessionId}?debug=1`)
    await gmPage.locator('.table-screen').waitFor()
    await gmPage.locator('.table-status .conn-live').waitFor()
    await waitReady(gmPage, 'GM')
    console.log('• GM seated with the canvas stage')

    /* ------------------------------ map fixture --------------------------- */

    const upload = await gmPage.evaluate(
      async ({ campaignId: id, width, height }) => {
        const canvas = document.createElement('canvas')
        canvas.width = width
        canvas.height = height
        const ctx = canvas.getContext('2d')
        if (!ctx) throw new Error('2d canvas unavailable')

        let seed = 0x5eed
        const random = () => {
          seed = (seed * 1664525 + 1013904223) % 4294967296
          return seed / 4294967296
        }

        ctx.fillStyle = '#15141a'
        ctx.fillRect(0, 0, width, height)

        // Stone flags, slightly varied so the preview is not a flat colour.
        for (let y = 0; y < height; y += 100) {
          for (let x = 0; x < width; x += 100) {
            ctx.fillStyle = `rgba(255, 255, 255, ${(0.03 + random() * 0.07).toFixed(3)})`
            ctx.fillRect(x + 2, y + 2, 96, 96)
          }
        }

        const rooms: Array<[number, number, number, number]> = [
          [200, 200, 1600, 1100],
          [2000, 260, 1500, 900],
          [3700, 200, 1900, 1300],
          [400, 1600, 1300, 1500],
          [1950, 1450, 1500, 1600],
          [3700, 1750, 1900, 1450],
        ]
        for (const [x, y, w, h] of rooms) {
          ctx.fillStyle = 'rgba(46, 38, 30, 0.85)'
          ctx.fillRect(x, y, w, h)
          ctx.strokeStyle = 'rgba(150, 122, 74, 0.9)'
          ctx.lineWidth = 10
          ctx.strokeRect(x, y, w, h)
        }

        // A pool of water and a few rubble piles.
        ctx.fillStyle = 'rgba(38, 74, 96, 0.85)'
        ctx.beginPath()
        ctx.ellipse(3200, 1800, 620, 320, 0.2, 0, Math.PI * 2)
        ctx.fill()
        ctx.fillStyle = 'rgba(90, 84, 72, 0.75)'
        for (let i = 0; i < 160; i++) {
          const cx = random() * width
          const cy = random() * height
          const radius = 16 + random() * 44
          ctx.beginPath()
          ctx.arc(cx, cy, radius, 0, Math.PI * 2)
          ctx.fill()
        }

        ctx.fillStyle = 'rgba(235, 228, 210, 0.5)'
        ctx.font = 'bold 150px ui-sans-serif, system-ui, sans-serif'
        ctx.fillText('THE SUNKEN VAULT', 260, 430)

        const blob = await new Promise<Blob | null>((resolve) =>
          canvas.toBlob(resolve, 'image/webp', 0.82),
        )
        if (!blob) throw new Error('could not encode the map fixture')

        const form = new FormData()
        form.append('file', blob, 'sunken-vault.webp')
        const response = await fetch(`/api/campaigns/${id}/assets?kind=map`, {
          method: 'POST',
          body: form,
        })
        if (!response.ok) {
          throw new Error(`map upload failed: ${response.status} ${await response.text()}`)
        }
        const body = await response.json()
        return {
          id: body.asset.id as string,
          width: body.asset.width as number,
          height: body.asset.height as number,
          bytes: body.asset.bytes as number,
        }
      },
      { campaignId, width: MAP_WIDTH, height: MAP_HEIGHT },
    )

    assert(upload.width === MAP_WIDTH && upload.height === MAP_HEIGHT, 'map fixture was resized')
    console.log(
      `• uploaded a ${upload.width}×${upload.height} map (${Math.round(upload.bytes / 1024)} kB)`,
    )

    const meta = await gmContext.request.get(`${base}/api/assets/${upload.id}/meta`)
    assert(meta.ok(), `asset meta failed: ${meta.status()}`)
    assert((await meta.json()).preview === true, 'large map did not get a preview image')
    const preview = await gmContext.request.get(`${base}/api/assets/${upload.id}/preview`)
    assert(
      preview.ok() && (preview.headers()['content-type'] ?? '').includes('image/webp'),
      'preview image is not served',
    )

    const previewLoaded = gmPage.waitForResponse(
      (response) =>
        response.url().includes(`/api/assets/${upload.id}/preview`) && response.status() === 200,
      { timeout: 20_000 },
    )
    const scenePatch = await gmContext.request.patch(`${base}/api/scenes/${sceneId}`, {
      data: {
        mapAssetId: upload.id,
        width: MAP_WIDTH,
        height: MAP_HEIGHT,
        gridType: 'square',
        gridSize: GRID_SIZE,
        offsetX: 0,
        offsetY: 0,
      },
    })
    assert(scenePatch.ok(), `scene patch failed: ${scenePatch.status()} ${await scenePatch.text()}`)
    await previewLoaded
    await waitForState(
      gmPage,
      `s.scene && s.scene.mapAssetId === ${JSON.stringify(upload.id)} && s.scene.width === ${MAP_WIDTH}`,
      'the scene calibration patch',
    )
    // textures = 1 means the map bitmap is on the GPU.
    await gmPage.waitForFunction(() => (window.__vtt?.perf().textures ?? 0) >= 1, undefined, {
      timeout: 20_000,
    })
    console.log('• map applied at 6000×3500 and the 2048 px preview is on the stage')

    /* ------------------------------- tokens ------------------------------- */

    const sidebar = gmPage.locator('.table-sidebar')
    await sidebar.getByLabel('New token name').fill('Ogre')
    await sidebar.getByLabel('Token kind').selectOption('monster')
    await sidebar.getByLabel('Token size').selectOption('2')
    await sidebar.getByRole('button', { name: 'Add at map centre' }).click()
    const ogre = await requireToken(gmPage, 'Ogre')
    assert(ogre.w === 180 && ogre.h === 180, '2×2 token preset did not produce a 180 px footprint')

    await gmPage.evaluate(() => {
      window.__vtt?.addToken('Goblin', {
        kind: 'monster',
        x: 2400,
        y: 1200,
        w: 80,
        h: 80,
        z: 2,
      })
    })
    const goblin = await requireToken(gmPage, 'Goblin')
    console.log(`• added Ogre (${ogre.id}) and Goblin (${goblin.id}) through the UI and intents`)

    /* --------------------------- zoom, pan, tokens ------------------------ */

    const fitScale = (await gmPage.evaluate(() => window.__vtt?.camera()))?.scale
    assert(fitScale && fitScale > 0, 'no camera after fit')

    const rect = await canvasRect(gmPage)
    assert(MAP_WIDTH * fitScale <= rect.width + 1, 'a 6000 px map does not fit the stage width')

    await gmPage.getByTestId('tool-select').click()
    await gmPage.getByTestId('tool-fit').click()
    await gmPage.getByTitle('Zoom in (+)').click()
    await gmPage.getByTitle('Zoom in (+)').click()
    const zoomed = await gmPage.evaluate(() => window.__vtt?.camera())
    assert(zoomed && zoomed.scale > fitScale * 1.3, 'toolbar zoom did not change the camera scale')

    // Pan from empty space: the camera moves, the tokens must not.
    const beforePan = await readState(gmPage)
    assert(beforePan, 'no state before panning')
    const panFrom = { x: rect.left + 60, y: rect.top + rect.height - 60 }
    await drag(gmPage, panFrom, { x: panFrom.x + 120, y: panFrom.y + 60 }, 10)
    await gmPage.waitForTimeout(80)
    const panned = await gmPage.evaluate(() => window.__vtt?.camera())
    assert(
      panned && Math.abs(panned.x - zoomed.x) > 40,
      'drag on empty space did not pan the camera',
    )
    const afterPan = await readState(gmPage)
    assert(afterPan, 'no state after panning')
    assert(
      tokenNamed(afterPan, 'Ogre')?.x === tokenNamed(beforePan, 'Ogre')?.x,
      'panning moved a token',
    )

    // Space+drag starting on a token is still a pan, not a token drag.
    const ogreCenter = await tokenCenter(gmPage, ogre.id)
    const beforeSpacePan = await readState(gmPage)
    assert(beforeSpacePan, 'no state before space-pan')
    const spaceCamera = await gmPage.evaluate(() => window.__vtt?.camera())
    assert(spaceCamera, 'no camera before space-pan')
    await gmPage.keyboard.down('Space')
    await drag(gmPage, ogreCenter, { x: ogreCenter.x - 90, y: ogreCenter.y - 40 }, 10)
    await gmPage.keyboard.up('Space')
    await gmPage.waitForTimeout(80)
    const afterSpaceCamera = await gmPage.evaluate(() => window.__vtt?.camera())
    const afterSpacePan = await readState(gmPage)
    assert(afterSpaceCamera && afterSpaceCamera.x !== spaceCamera.x, 'Space+drag did not pan')
    assert(afterSpacePan, 'no state after space-pan')
    assert(
      tokenNamed(afterSpacePan, 'Ogre')?.x === tokenNamed(beforeSpacePan, 'Ogre')?.x &&
        tokenNamed(afterSpacePan, 'Ogre')?.y === tokenNamed(beforeSpacePan, 'Ogre')?.y,
      'Space+drag moved the token instead of panning',
    )

    // Fit again, then a real token drag.
    await gmPage.getByTestId('tool-fit').click()
    await gmPage.waitForTimeout(80)
    const beforeDrag = await readState(gmPage)
    assert(beforeDrag, 'no state before drag')
    const dragStart = await tokenCenter(gmPage, ogre.id)
    await drag(gmPage, dragStart, { x: dragStart.x + 170, y: dragStart.y + 90 }, 16)
    const dragged = await waitFor(async () => {
      const state = await readState(gmPage)
      if (!state) return null
      const token = tokenNamed(state, 'Ogre')
      if (!token) return null
      return Math.abs(token.x - (tokenNamed(beforeDrag, 'Ogre')?.x ?? 0)) > 100 ? state : null
    }, 'the GM token move')
    const movedOgre = tokenNamed(dragged, 'Ogre')
    assert(movedOgre, 'Ogre vanished after the drag')
    const cell = GRID_SIZE
    assert(
      Math.abs((movedOgre.x - cell / 2) % cell) < 0.01 ||
        Math.abs((movedOgre.x + cell / 2) % cell) < 0.01,
      `drag did not snap to a cell centre (x=${movedOgre.x})`,
    )
    console.log(
      `• dragged Ogre to ${movedOgre.x.toFixed(0)}, ${movedOgre.y.toFixed(0)} (grid snapped)`,
    )

    /* -------------------------------- measure ---------------------------- */

    await gmPage.getByTestId('tool-measure').click()
    const fromWorld = { x: 1050, y: 1050 }
    const toWorld = { x: 1650, y: 1050 }
    const fromClient = await canvasPoint(gmPage, fromWorld)
    const toClient = await canvasPoint(gmPage, toWorld)
    await drag(gmPage, fromClient, toClient, 12)
    const readout = await gmPage.getByTestId('measure-readout').innerText()
    assert(/30 ft/.test(readout), `measurement read "${readout}", expected 30 ft`)
    assert(/near/.test(readout), `measurement read "${readout}", expected the near band`)
    await gmPage.keyboard.press('Escape')
    await gmPage.getByTestId('measure-hud').waitFor({ state: 'detached' })
    console.log(`• measured ${readout}`)

    /* ---------------------------- grid calibration ----------------------- */

    await sidebar.getByTestId('grid-type').selectOption('hex')
    await sidebar.getByTestId('grid-size').fill('120')
    await sidebar.getByTestId('apply-grid').click()
    await waitForState(
      gmPage,
      `s.scene.gridType === 'hex' && s.scene.gridSize === 120 && s.scene.offsetX === 0`,
      'the hex grid calibration',
    )
    await gmPage.getByTestId('tool-fit').click()
    console.log('• grid calibrated to pointy-top hexes, 120 px cells')

    /* ------------------------------ context menu ------------------------- */

    const menu = gmPage.getByTestId('context-menu')
    const ogrePoint = await tokenCenter(gmPage, ogre.id)
    await gmPage.mouse.click(ogrePoint.x, ogrePoint.y, { button: 'right' })
    await menu.waitFor()
    const menuText = await menu.innerText()
    assert(
      /ogre/i.test(menuText),
      `context menu did not target the token: ${JSON.stringify(menuText)} at ${JSON.stringify(ogrePoint)}`,
    )
    await menu.getByRole('menuitem', { name: 'Lock token' }).click()
    await waitForState(
      gmPage,
      `s.tokens[${JSON.stringify(ogre.id)}].locked === true`,
      'the lock patch',
    )

    await gmPage.mouse.click(ogrePoint.x, ogrePoint.y, { button: 'right' })
    await menu.waitFor()
    await menu.getByRole('menuitem', { name: 'Unlock token' }).click()
    await waitForState(
      gmPage,
      `s.tokens[${JSON.stringify(ogre.id)}].locked === false`,
      'the unlock patch',
    )

    // Long press is the touch equivalent of a right-click.
    await gmPage.mouse.move(ogrePoint.x, ogrePoint.y)
    await gmPage.mouse.down()
    await gmPage.waitForTimeout(700)
    await menu.waitFor()
    const longPressText = await menu.innerText()
    assert(
      longPressText.includes('Delete') || longPressText.includes('Remove'),
      'long-press menu lacks token actions',
    )
    await gmPage.mouse.up()
    await gmPage.keyboard.press('Escape')
    await menu.waitFor({ state: 'detached' })
    console.log('• right-click and long-press menus both opened on the token')

    /* ------------------------------- conditions -------------------------- */

    await gmPage.mouse.click(ogrePoint.x, ogrePoint.y)
    await sidebar.getByTestId('condition-poisoned').click()
    await waitForState(
      gmPage,
      `s.tokens[${JSON.stringify(ogre.id)}].conditions.indexOf('poisoned') >= 0`,
      'the poisoned condition',
    )
    await waitForState(gmPage, `s.selectedTokenIds.length === 1`, 'the token selection')
    console.log('• applied the poisoned condition from the sidebar')

    /* ------------------------------ multi-select ------------------------- */

    const goblinPoint = await tokenCenter(gmPage, goblin.id)
    await gmPage.keyboard.down('Shift')
    await gmPage.mouse.click(goblinPoint.x, goblinPoint.y)
    await gmPage.keyboard.up('Shift')
    await waitForState(gmPage, `s.selectedTokenIds.length === 2`, 'shift-click multi-select')

    // Shift-drag on empty map is a marquee.
    await gmPage.mouse.click(rect.left + 40, rect.top + rect.height - 40)
    await waitForState(gmPage, `s.selectedTokenIds.length === 0`, 'a cleared selection')
    await gmPage.keyboard.down('Shift')
    await drag(
      gmPage,
      { x: rect.left + 40, y: rect.top + rect.height - 40 },
      { x: rect.left + rect.width * 0.7, y: rect.top + 120 },
      14,
    )
    await gmPage.keyboard.up('Shift')
    await waitForState(gmPage, `s.selectedTokenIds.length === 2`, 'the marquee selection')
    await gmPage.keyboard.press('Escape')
    console.log('• shift-click and marquee both select multiple tokens')

    /* ------------------------- player joins and syncs -------------------- */

    const playerContext = await browser.newContext({ viewport: { width: 1024, height: 768 } })
    contexts.push(playerContext)
    await installTranspileShim(playerContext)
    const playerPage = await playerContext.newPage()
    watchConsole(playerPage, 'player', errors)

    await playerPage.goto(`${base}/j/${inviteCode}`)
    await playerPage.getByLabel('Your name at the table').fill('Ara')
    await playerPage.getByRole('button', { name: 'Join the table' }).click()
    await playerPage.locator('.table-screen').waitFor()
    await playerPage.locator('.table-status .conn-live').waitFor()
    await playerPage.goto(`${base}/s/${sessionId}?debug=1`)
    await playerPage.locator('.table-status .conn-live').waitFor()
    await waitReady(playerPage, 'player')

    const playerState = await waitFor(async () => {
      const state = await readState(playerPage)
      if (!state) return null
      return Object.keys(state.tokens).length >= 2 ? state : null
    }, 'the player to receive the tokens')
    assert(
      playerState.scene?.gridType === 'hex' && playerState.scene.gridSize === 120,
      'player did not get the hex grid',
    )
    assert(
      tokenNamed(playerState, 'Ogre')?.x === movedOgre.x,
      'player token position differs from the GM',
    )
    const playerMember = Object.values(playerState.members).find(
      (member) => member.displayName === 'Ara',
    )
    assert(playerMember, 'player member is missing from the roster')
    assert(!playerState.isGm, 'player page thinks it is the GM')
    console.log('• player joined, saw both tokens and the calibrated hex grid')

    /* ------------------------- ownership and player drag ----------------- */

    const gmOgrePoint = await tokenCenter(gmPage, ogre.id)
    await gmPage.mouse.click(gmOgrePoint.x, gmOgrePoint.y)
    await sidebar.locator('select[aria-label="Token owner"]').last().selectOption({ label: 'Ara' })
    await waitForState(
      gmPage,
      `s.tokens[${JSON.stringify(ogre.id)}].ownerMemberId === ${JSON.stringify(playerMember.id)}`,
      'the token owner',
    )

    // Give the player more room, then drag their own token.
    await playerPage.getByTestId('toggle-sidebar').click()
    await playerPage.getByTestId('tool-fit').click()
    const playerDragFrom = await tokenCenter(playerPage, ogre.id)
    const beforePlayerDrag = await readState(gmPage)
    assert(beforePlayerDrag, 'no GM state before the player drag')
    await drag(
      playerPage,
      playerDragFrom,
      { x: playerDragFrom.x - 130, y: playerDragFrom.y - 70 },
      16,
    )
    const playerMoved = await waitFor(
      async () => {
        const state = await readState(gmPage)
        if (!state) return null
        const token = tokenNamed(state, 'Ogre')
        const before = tokenNamed(beforePlayerDrag, 'Ogre')
        if (!token || !before) return null
        return Math.abs(token.x - before.x) > 100 ? token : null
      },
      'the GM to see the player move',
      5000,
    )
    console.log(
      `• player moved their owned token; GM now sees ${playerMoved.x.toFixed(0)}, ${playerMoved.y.toFixed(0)}`,
    )

    /* ---------------------- locked tokens resist player drags ------------ */

    const lockPoint = await tokenCenter(gmPage, ogre.id)
    await gmPage.mouse.click(lockPoint.x, lockPoint.y, { button: 'right' })
    await menu.waitFor()
    await menu.getByRole('menuitem', { name: 'Lock token' }).click()
    await waitForState(
      gmPage,
      `s.tokens[${JSON.stringify(ogre.id)}].locked === true`,
      'the second lock patch',
    )

    const lockedFrom = await tokenCenter(playerPage, ogre.id)
    await drag(playerPage, lockedFrom, { x: lockedFrom.x + 80, y: lockedFrom.y + 60 }, 10)
    await playerPage.waitForTimeout(300)
    const stillLocked = await readState(gmPage)
    assert(stillLocked, 'no GM state after the locked drag')
    assert(
      tokenNamed(stillLocked, 'Ogre')?.x === playerMoved.x &&
        tokenNamed(stillLocked, 'Ogre')?.y === playerMoved.y,
      'a player moved a locked token',
    )
    const unlockPoint = await tokenCenter(gmPage, ogre.id)
    await gmPage.mouse.click(unlockPoint.x, unlockPoint.y, { button: 'right' })
    await menu.waitFor()
    await menu.getByRole('menuitem', { name: 'Unlock token' }).click()
    await waitForState(
      gmPage,
      `s.tokens[${JSON.stringify(ogre.id)}].locked === false`,
      'the final unlock',
    )
    console.log('• locked token ignored the player drag, then unlocked')

    /* ------------------------------ persistence -------------------------- */

    const gmBeforeReload = await readState(gmPage)
    assert(gmBeforeReload, 'no GM state before reload')
    await gmPage.reload()
    await gmPage.locator('.table-status .conn-live').waitFor()
    await waitReady(gmPage, 'GM after reload')
    const gmReloaded = await waitFor(async () => {
      const state = await readState(gmPage)
      if (!state) return null
      return Object.keys(state.tokens).length >= 2 ? state : null
    }, 'the GM state after reload')
    assert(
      gmReloaded.scene?.gridType === 'hex' && gmReloaded.scene.gridSize === 120,
      'grid calibration did not persist',
    )
    assert(gmReloaded.scene.mapAssetId === upload.id, 'map did not persist')
    assert(
      tokenNamed(gmReloaded, 'Ogre')?.x === tokenNamed(gmBeforeReload, 'Ogre')?.x,
      'token position did not persist',
    )
    assert(
      tokenNamed(gmReloaded, 'Ogre')?.conditions.includes('poisoned'),
      'token condition did not persist',
    )

    await playerPage.reload()
    await playerPage.locator('.table-status .conn-live').waitFor()
    await waitReady(playerPage, 'player after reload')
    const playerReloaded = await waitFor(async () => {
      const state = await readState(playerPage)
      if (!state) return null
      return Object.keys(state.tokens).length >= 2 ? state : null
    }, 'the player state after reload')
    assert(
      playerReloaded.members[playerMember.id]?.displayName === 'Ara',
      'the player seat did not survive reload',
    )
    assert(
      tokenNamed(playerReloaded, 'Ogre')?.x === playerMoved.x,
      'player token position did not persist',
    )
    console.log('• reload kept the map, hex grid, conditions, seat and both token positions')

    /* ------------------------------- screenshots ------------------------- */

    if (process.env.E2E_SCREENSHOTS !== '0') {
      const assets = path.join(repoRoot, 'docs/assets')
      await gmPage.evaluate((id) => window.__vtt?.select([id]), ogre.id)
      await gmPage.getByTestId('tool-fit').click()
      await gmPage.waitForTimeout(250)
      await gmPage.screenshot({ path: path.join(assets, 'phase3-gm.png') })

      // A reload resets the panel to open; only toggle when it is closed.
      const playerPanel = playerPage.getByTestId('toggle-sidebar')
      if ((await playerPanel.getAttribute('aria-pressed')) === 'false') await playerPanel.click()
      await playerPage.getByTestId('tool-fit').click()
      await playerPage.evaluate((id) => window.__vtt?.select([id]), ogre.id)
      await playerPage.waitForTimeout(250)
      await playerPage.screenshot({ path: path.join(assets, 'phase3-player.png') })
      console.log('• screenshots written to docs/assets/phase3-*.png')
    }

    /* ---------------------------- 100-token perf ------------------------- */

    // The room has a 120-mutations-per-10s budget; let the earlier intents age
    // out before adding the perf population in one burst.
    console.log('• waiting out the room mutation window before the perf burst…')
    await gmPage.waitForTimeout(10_500)
    const population = await readState(gmPage)
    assert(population, 'no state before the perf population')
    const baseCount = Object.keys(population.tokens).length

    // Measure the renderer itself before and after the population. Counting
    // requestAnimationFrame ticks in a headless runner mostly measures the
    // compositor's vsync behaviour, not the cost of the stage.
    const benchBefore = await gmPage.evaluate(() => window.__vtt?.bench(60))
    assert(benchBefore, 'no renderer bench before the burst')

    await gmPage.evaluate((count) => {
      const vtt = window.__vtt
      if (!vtt) return
      for (let index = 0; index < count; index++) {
        const col = index % 10
        const row = Math.floor(index / 10)
        vtt.addToken(`Perf ${index + 1}`, {
          kind: index % 3 === 0 ? 'pc' : 'npc',
          x: 380 + col * 560,
          y: 330 + row * 290,
          w: 72,
          h: 72,
          z: 3 + index,
        })
      }
    }, 100)
    await waitForState(
      gmPage,
      `Object.keys(s.tokens).length >= ${baseCount + 100}`,
      'the 100-token population',
      15_000,
    )
    // The store update reaches React one effect later; wait until the renderer
    // has actually built the token views before sampling frames.
    await gmPage.waitForFunction(
      (expected) => (window.__vtt?.perf().tokens ?? 0) >= expected,
      baseCount + 100,
      { timeout: 10_000, polling: 50 },
    )

    const benchAfter = await gmPage.evaluate(() => window.__vtt?.bench(60))
    assert(benchAfter, 'no renderer bench after the burst')

    const beforeSample = await gmPage.evaluate(() => window.__vtt?.perf())
    assert(beforeSample, 'no perf sample before the run')
    const perf = await gmPage.evaluate(async () => {
      const vtt = window.__vtt
      if (!vtt) throw new Error('debug bridge missing')
      vtt.fit()
      const start = performance.now()
      let frame = 0
      await new Promise<void>((resolve) => {
        const tick = () => {
          const camera = vtt.camera()
          vtt.setCamera(
            camera.x + (frame % 2 === 0 ? 4 : -4),
            camera.y + (frame % 3 === 0 ? 3 : -3),
            camera.scale,
          )
          frame += 1
          if (performance.now() - start < 1800) requestAnimationFrame(tick)
          else resolve()
        }
        requestAnimationFrame(tick)
      })
      return vtt.perf()
    })

    const sampledFrames = perf.frames - beforeSample.frames
    console.log(
      `  bench: ${benchBefore.ms} ms/frame at ${baseCount} tokens, ` +
        `${benchAfter.ms} ms/frame at ${baseCount + 100} tokens ` +
        `(~${benchAfter.fps} fps render budget)`,
    )
    console.log(
      `  rAF sample: ${sampledFrames} frames, ${perf.fps} fps, ` +
        `${perf.tokens} tokens, ${perf.textures} textures, DPR ${perf.dpr}`,
    )

    assert(perf.tokens >= baseCount + 100, `only ${perf.tokens} tokens reached the stage`)
    assert(perf.textures <= 97, `texture budget exceeded: ${perf.textures} textures`)
    assert(
      benchAfter.ms <= 16.7,
      `the renderer took ${benchAfter.ms} ms per frame at 100 tokens; that is under 60 fps`,
    )
    assert(
      perf.fps >= 40,
      `the stage only reached ${perf.fps} fps with 100 tokens while the camera moved`,
    )
    assert(sampledFrames > 30, `the stage rendered only ${sampledFrames} frames during the sample`)
    console.log(
      `• 100-token acceptance: ${benchAfter.ms} ms/frame, ${perf.fps} fps, ` +
        `${perf.tokens} tokens, ${perf.textures} textures, DPR ${perf.dpr}`,
    )

    /* ------------------------------ console check ------------------------ */

    await gmPage.waitForTimeout(300)
    if (errors.length > 0) fail(`browser errors:\n  ${errors.join('\n  ')}`)

    console.log('\n✓ Phase 3 acceptance passed')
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
