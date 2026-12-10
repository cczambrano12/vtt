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
import { crc32, deflateSync, inflateSync } from 'node:zlib'
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core'
import { io as connectSocket } from 'socket.io-client'
import { readDrawnMap, runDrawing, type DrawingDeps } from './lib/e2e-drawing'
import { runFog } from './lib/e2e-fog'
import { runScenes } from './lib/e2e-scenes'
import { base32Decode, totp } from '../apps/server/src/lib/totp'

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
  light?: { enabled: boolean; radius: number } | null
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

type DebugMember = { id: string; role: string; displayName: string; diceTheme?: string }

type ShareStats = {
  hosting: boolean
  peers: { socketId: string; state: string; bytesSent: number; framesEncoded: number }[]
  viewer: { state: string; framesDecoded: number; width: number; height: number } | null
}

type DebugRoll = {
  id: string
  memberId: string
  requestId: string
  formula: string
  dice: { sides: number; face: number; dropped: boolean }[]
  total: number
  secret: boolean
  theme: string
}

type DebugWall = {
  id: string
  points: [number, number][]
  kind: 'wall' | 'door' | 'window' | 'oneWay'
  open: boolean
  blocksLight: boolean
  blocksMove: boolean
}

type DebugState = {
  rev: number
  status: string
  isGm: boolean
  selfMemberId: string | null
  scene: DebugScene | null
  tokens: Record<string, DebugToken>
  members: Record<string, DebugMember>
  walls: Record<string, DebugWall>
  lights: Record<string, { id: string; x: number; y: number }>
  rolls: DebugRoll[]
  sessionState: {
    combat: {
      round: number
      turn: number
      entries: { tokenId: string | null; name: string; initiative: number | null }[]
    } | null
    handout: { assetId: string; title: string } | null
  }
  selectedTokenIds: string[]
  problem: string | null
}

type Camera = { x: number; y: number; scale: number }
type Perf = {
  fps: number
  frames: number
  tokens: number
  walls: number
  textures: number
  dpr: number
}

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
      worldClient(x: number, y: number): Vec
      wallState(): { draftPoints: number; canUndo: boolean; canRedo: boolean }
      editorWalls(): number
      lighting(): { enabled: boolean; lights: number; lastComputeMs: number; recomputes: number }
      lightPolygons(): Record<string, [number, number][]>
      canSee(x: number, y: number): boolean
      preview(on: boolean): void
      roll(formula: string, secret?: boolean): string | null
      diceActive(): boolean
      revealed(): Record<string, number>
      allRolls(): DebugRoll[]
      shareCanvas(): boolean
      stopShare(): void
      shareStats(): Promise<ShareStats>
      screenSize(): { width: number; height: number }
      perf(): Perf
      bench(frames?: number): { ms: number; fps: number; frames: number }
      tool(tool: 'select' | 'measure' | 'wall' | 'light'): void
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

/** The old process must be gone before a new one can take its port. */
async function waitForDown(url: string, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      await fetch(url)
    } catch {
      return
    }
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  fail(`The server at ${url} did not stop`)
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

function watchConsole(page: Page, label: string, errors: string[], expected: RegExp[] = []): void {
  const record = (entry: string) => {
    if (expected.some((pattern) => pattern.test(entry))) return
    errors.push(entry)
    // Printed as it happens, so the failing step is visible in the log.
    console.log(`  ! ${entry}`)
  }
  page.on('console', (message) => {
    if (message.type() === 'error') record(`${label} console: ${message.text()}`)
  })
  page.on('pageerror', (error) => record(`${label} pageerror: ${error.message}`))
}

/**
 * Functions passed to `page.evaluate` are transpiled by tsx, which injects
 * esbuild's `__name()` helper into named inner functions. The browser has no
 * such helper, so install a no-op before any page script runs.
 */
async function installTranspileShim(
  context: BrowserContext,
  { english = true }: { english?: boolean } = {},
): Promise<void> {
  await context.addInitScript({
    content: 'globalThis.__name = globalThis.__name || ((value) => value);',
  })
  // The app defaults to Spanish; the acceptance checks read English text.
  // The language section uses a context without this to test the default.
  if (english) {
    await context.addInitScript({ content: "localStorage.setItem('vtt.language', 'en');" })
  }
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
      walls: state.walls,
      lights: state.lights,
      rolls: state.rolls,
      sessionState: state.sessionState,
      selectedTokenIds: state.selectedTokenIds,
      problem: state.problem,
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
  // Polled from Node with `page.evaluate` (a DevTools-protocol call, outside
  // the page's CSP). Playwright's in-page polling would build the predicate
  // with eval, which the production CSP refuses, as it should.
  const probe = `(() => {
    const vtt = window.__vtt
    if (!vtt || !vtt.ready()) return false
    const s = vtt.state()
    try {
      return Boolean(${expression})
    } catch {
      return false
    }
  })()`
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await page.evaluate(probe).catch(() => false)) return
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  fail(`Timed out waiting for ${label}`)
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

async function worldClient(page: Page, point: Vec): Promise<Vec> {
  const result = await page.evaluate(({ x, y }) => window.__vtt?.worldClient(x, y) ?? null, point)
  if (!result) fail('debug bridge is missing')
  return result
}

/** Clicks world points one by one, pausing so no pair reads as a double-tap. */
async function clickWorld(page: Page, points: Vec[]): Promise<void> {
  for (const point of points) {
    const at = await worldClient(page, point)
    await page.mouse.click(at.x, at.y)
    await page.waitForTimeout(380)
  }
}

/**
 * Average luminance (0–255) of a small square of the page, read from a real
 * screenshot, i.e. what the user sees after compositing, not what the app
 * thinks it drew. Decodes the PNG with zlib; no image library needed.
 */
async function luminanceAt(page: Page, client: Vec, size = 7): Promise<number> {
  const png = await page.screenshot({
    clip: {
      x: Math.round(client.x - size / 2),
      y: Math.round(client.y - size / 2),
      width: size,
      height: size,
    },
    type: 'png',
  })
  const { width, height, channels, pixels } = decodePng(png)
  let sum = 0
  for (let index = 0; index < width * height; index++) {
    const r = pixels[index * channels]!
    const g = pixels[index * channels + 1]!
    const b = pixels[index * channels + 2]!
    sum += 0.2126 * r + 0.7152 * g + 0.0722 * b
  }
  return sum / (width * height)
}

function decodePng(buffer: Buffer): {
  width: number
  height: number
  channels: number
  pixels: Uint8Array
} {
  let offset = 8
  let width = 0
  let height = 0
  let colorType = 0
  const data: Buffer[] = []
  while (offset < buffer.length) {
    const length = buffer.readUInt32BE(offset)
    const type = buffer.toString('ascii', offset + 4, offset + 8)
    const body = buffer.subarray(offset + 8, offset + 8 + length)
    if (type === 'IHDR') {
      width = body.readUInt32BE(0)
      height = body.readUInt32BE(4)
      if (body[8] !== 8 || body[12] !== 0) fail('unsupported PNG (need 8-bit, non-interlaced)')
      colorType = body[9]!
    } else if (type === 'IDAT') data.push(body)
    else if (type === 'IEND') break
    offset += length + 12
  }
  const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : fail(`PNG colour type ${colorType}`)
  const raw = inflateSync(Buffer.concat(data))
  const stride = width * channels
  const pixels = new Uint8Array(height * stride)
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]!
    for (let x = 0; x < stride; x++) {
      const value = raw[y * (stride + 1) + 1 + x]!
      const left = x >= channels ? pixels[y * stride + x - channels]! : 0
      const up = y > 0 ? pixels[(y - 1) * stride + x]! : 0
      const upLeft = y > 0 && x >= channels ? pixels[(y - 1) * stride + x - channels]! : 0
      let predicted = 0
      if (filter === 1) predicted = left
      else if (filter === 2) predicted = up
      else if (filter === 3) predicted = (left + up) >> 1
      else if (filter === 4) {
        const p = left + up - upLeft
        const pa = Math.abs(p - left)
        const pb = Math.abs(p - up)
        const pc = Math.abs(p - upLeft)
        predicted = pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft
      }
      pixels[y * stride + x] = (value + predicted) & 0xff
    }
  }
  return { width, height, channels, pixels }
}

/** A valid solid-colour PNG, built with zlib (no image library in the script). */
function solidPng(width: number, height: number, [r, g, b]: [number, number, number]): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const head = Buffer.alloc(8)
    head.writeUInt32BE(data.length, 0)
    head.write(type, 4, 'ascii')
    const crc = Buffer.alloc(4)
    crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])) >>> 0, 0)
    return Buffer.concat([head, data, crc])
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header[8] = 8 // bit depth
  header[9] = 2 // RGB
  const row = Buffer.concat([
    Buffer.from([0]),
    Buffer.from(Array.from({ length: width }, () => [r, g, b]).flat()),
  ])
  const pixels = deflateSync(Buffer.concat(Array.from({ length: height }, () => row)))
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', pixels),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

const wallCount = (state: DebugState | null) => (state ? Object.keys(state.walls).length : 0)

async function drag(page: Page, from: Vec, to: Vec, steps = 14): Promise<void> {
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(to.x, to.y, { steps })
  await page.mouse.up()
}

/* ----------------------------------- main --------------------------------- */

/** E2E_QUICK=1: the CI slice (no perf benches, no 100 rolls, one share viewer). */
const quick = process.env.E2E_QUICK === '1'
/** E2E_SKIP_PERF=1: everything but the GPU benches (CI runners have no GPU). */
const skipPerf = process.env.E2E_SKIP_PERF === '1'

async function main(): Promise<void> {
  if (!existsSync(path.join(repoRoot, 'apps/web/dist/index.html'))) {
    fail('apps/web/dist is missing. Run `pnpm build` first.')
  }

  const port = await freePort()
  const base = `http://127.0.0.1:${port}`
  const dataDir = mkdtempSync(path.join(tmpdir(), 'vtt-e2e-'))

  const startServer = (): ChildProcess => {
    const child = spawn('pnpm', ['--filter', '@vtt/server', 'start'], {
      cwd: repoRoot,
      env: {
        ...process.env,
        // Production mode: the real CSP, cookie and logging paths are what we test.
        NODE_ENV: 'production',
        HOST: '127.0.0.1',
        PORT: String(port),
        DATA_DIR: dataDir,
        APP_URL: base,
        SESSION_SECRET: 'e2e-only-session-secret-value-that-is-long-enough',
        // Six browsers from one loopback address would trip the per-IP limits.
        RATE_LIMIT_EXEMPT_LOOPBACK: '1',
      },
      // stdout is not read: production logs every request and an unread pipe
      // would eventually block the server.
      stdio: ['ignore', 'ignore', 'pipe'],
    })
    child.stderr?.on('data', (chunk: Buffer) => process.stderr.write(chunk))
    return child
  }
  let server = startServer()

  let browser: Browser | null = null
  const contexts: BrowserContext[] = []

  try {
    await waitForHttp(`${base}/api/health`)
    console.log(`• server ${base} (data ${dataDir})`)

    browser = await chromium.launch({
      executablePath: findChromium(),
      headless: true,
      // WebRTC between two local pages: use real host candidates instead of
      // mDNS names, which do not resolve between headless contexts.
      args: [
        '--disable-features=WebRtcHideLocalIpsWithMdns',
        // CI runners have no GPU: render WebGL with SwiftShader, which newer
        // Chrome no longer enables on its own.
        ...(process.env.CI ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : []),
      ],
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

    // The GM gets to the table the way a person does: from the campaign page.
    await gmPage.goto(`${base}/campaigns/${campaignId}`)
    await gmPage.getByTestId('open-table').click()
    await gmPage.waitForURL(`**/s/${sessionId}`)
    await gmPage.locator('.table-screen').waitFor()
    // Reload with the debug hooks the rest of the run reads.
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

    // Scenes start dark, and players are only sent what they can see. The
    // token, wall and sync checks below are about play, not fog: run them in
    // daylight. The lighting section switches back to dark.
    const setAmbient = async (value: number) => {
      await gmPage.evaluate(
        (ambientLight) => window.__vtt?.send('scene:update', { patch: { ambientLight } }),
        value,
      )
      await waitForState(gmPage, `s.scene.ambientLight === ${value}`, `ambient light ${value}`)
    }
    await setAmbient(1)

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

    // Calibration draws the draft over the map before anything is saved.
    const before = (await readState(gmPage))!
    const ogreWidthBefore = before.tokens[ogre.id]!.w
    const cellBefore = before.scene!.gridSize
    await sidebar.getByTestId('grid-calibrate').click()
    // Map scale: nudge the image by 0.1 % steps (aspect kept), and Fit to a
    // counted number of cells; then back to 100 % for the rest of the run.
    const worldWidth = sidebar.getByLabel('Scene width')
    await sidebar.getByRole('button', { name: 'Map +0.1' }).click()
    await sidebar.getByRole('button', { name: 'Map +0.1' }).click()
    assert(
      (await worldWidth.inputValue()) === '6012',
      `map scale gave W ${await worldWidth.inputValue()}`,
    )
    assert(
      (await sidebar.getByLabel('Scene height').inputValue()) === '3507',
      'map scale lost the aspect ratio',
    )
    await sidebar.getByTestId('grid-size').fill('100')
    await sidebar.getByTestId('grid-cells-across').fill('59')
    await sidebar.getByTestId('grid-fit').click()
    assert(
      (await worldWidth.inputValue()) === '5900',
      `Fit gave W ${await worldWidth.inputValue()}`,
    )
    await sidebar.getByTestId('grid-map-scale').fill('100')
    assert((await worldWidth.inputValue()) === '6000', 'map scale did not return to 100 %')
    await sidebar.getByTestId('grid-type').selectOption('hex')
    await sidebar.getByTestId('grid-size').fill('120')
    await gmPage.waitForTimeout(150)
    assert(
      (await readState(gmPage))!.scene!.gridType !== 'hex',
      'the draft grid was saved before Apply',
    )
    if (process.env.E2E_SCREENSHOTS !== '0') {
      await gmPage.screenshot({ path: path.join(repoRoot, 'docs/assets/phase9-grid.png') })
    }
    await sidebar.getByTestId('apply-grid').click()
    await waitForState(
      gmPage,
      `s.scene.gridType === 'hex' && s.scene.gridSize === 120 && s.scene.offsetX === 0`,
      'the hex grid calibration',
    )
    // Tokens keep their size in cells: the Ogre grew with the cell.
    const expectedWidth = Math.round(ogreWidthBefore * (120 / cellBefore) * 100) / 100
    await waitForState(
      gmPage,
      `Math.abs(s.tokens[${JSON.stringify(ogre.id)}].w - ${expectedWidth}) < 0.02`,
      'the Ogre rescaled with the grid',
    )
    await sidebar.getByTestId('grid-calibrate-done').click()
    await gmPage.getByTestId('tool-fit').click()
    console.log(
      `• grid calibrated to pointy-top hexes, 120 px cells, previewed over the map first; the Ogre went ${ogreWidthBefore} → ${expectedWidth} px with it`,
    )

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
      return Object.keys(state.tokens).length >= 3 ? state : null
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
    const ownToken = tokenNamed(playerState, 'Ara')
    assert(
      ownToken?.kind === 'pc' && ownToken.ownerMemberId === playerMember.id,
      'the new player did not get a token of their own',
    )
    console.log('• player joined with a token of their own, saw both tokens and the hex grid')

    // The rest of the run drags the Ogre around the middle of the map, where
    // that token stands; take it off the table so clicks land on the Ogre.
    await gmPage.evaluate((id) => window.__vtt?.send('token:remove', { id }), ownToken.id)
    await waitForState(
      playerPage,
      `s.tokens[${JSON.stringify(ownToken.id)}] === undefined`,
      'the player token removed',
    )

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

    /* ----------------------- Phase 4: walls and doors --------------------- */

    // Draw a room with the mouse in the wall tool. Points snap to the hex grid;
    // clicking the first point again closes the room.
    const roomCenter = { x: 1200, y: 2900 }
    await gmPage.keyboard.press('w')
    await gmPage.getByTestId('wall-panel').waitFor()
    await gmPage.evaluate(({ x, y }) => {
      const vtt = window.__vtt
      if (!vtt) return
      const size = vtt.screenSize()
      vtt.setCamera(size.width / 2 - x * 0.4, size.height / 2 - y * 0.4, 0.4)
    }, roomCenter)
    const roomCorners = [
      { x: roomCenter.x - 400, y: roomCenter.y - 300 },
      { x: roomCenter.x + 400, y: roomCenter.y - 300 },
      { x: roomCenter.x + 400, y: roomCenter.y + 300 },
      { x: roomCenter.x - 400, y: roomCenter.y + 300 },
    ]
    await clickWorld(gmPage, [...roomCorners, roomCorners[0]!])
    await waitForState(
      gmPage,
      `Object.values(s.walls).some((w) => w.kind === 'wall' && w.points.length === 5)`,
      'the closed room',
    )
    const room = Object.values((await readState(gmPage))!.walls)[0]!
    assert(
      room.points[0]![0] === room.points[4]![0] && room.points[0]![1] === room.points[4]![1],
      'the room did not close on its first point',
    )
    console.log(`• drew a closed room (${room.points.length - 1} segments, grid-snapped)`)

    // Shift-click on the room's corner starts a new wall from that exact node
    // (a plain click would select the room); undo removes it again.
    const corner = { x: room.points[1]![0], y: room.points[1]![1] }
    const nearCorner = await worldClient(gmPage, corner)
    await gmPage.keyboard.down('Shift')
    await gmPage.mouse.click(nearCorner.x + 3, nearCorner.y - 2)
    await gmPage.keyboard.up('Shift')
    await gmPage.waitForTimeout(380)
    await clickWorld(gmPage, [{ x: corner.x + 600, y: corner.y }])
    await gmPage.keyboard.press('Enter')
    await waitForState(
      gmPage,
      `Object.values(s.walls).some((w) => w.points.length === 2 && w.points[0][0] === ${corner.x} && w.points[0][1] === ${corner.y})`,
      'the wall branched from the corner',
    )
    assert(
      Object.values((await readState(gmPage))!.walls).find((w) => w.id === room.id)!.points
        .length === 5,
      'branching changed the room',
    )
    await gmPage.keyboard.press('Control+z')
    await waitForState(gmPage, `Object.keys(s.walls).length === 1`, 'undoing the branch')
    console.log('• Shift-click on a corner started a new wall exactly on it; undo removed it')

    // A door across the Ogre's path, placed freely (Alt) and finished with Enter.
    const ogreNow = tokenNamed((await readState(gmPage))!, 'Ogre')!
    const doorX = ogreNow.x + 200
    await gmPage.evaluate(
      ({ x, y }) => {
        const vtt = window.__vtt
        if (!vtt) return
        const size = vtt.screenSize()
        vtt.setCamera(size.width / 2 - x * 0.3, size.height / 2 - y * 0.3, 0.3)
      },
      { x: doorX, y: ogreNow.y },
    )
    await gmPage.getByTestId('wall-kind-door').click()
    await gmPage.keyboard.down('Alt')
    await clickWorld(gmPage, [
      { x: doorX, y: ogreNow.y - 300 },
      { x: doorX, y: ogreNow.y + 300 },
    ])
    await gmPage.keyboard.up('Alt')
    await gmPage.keyboard.press('Enter')
    await waitForState(
      gmPage,
      `Object.values(s.walls).some((w) => w.kind === 'door' && !w.open)`,
      'the door',
    )
    const door = Object.values((await readState(gmPage))!.walls).find((w) => w.kind === 'door')!
    // Free placement lands within a screen pixel of the click; a hex snap would
    // move it by up to half a cell (60 world px).
    assert(
      Math.abs(door.points[0]![0] - doorX) < 5 && Math.abs(door.points[1]![0] - doorX) < 5,
      `Alt placement still snapped the door (x=${door.points[0]![0]}, wanted ${doorX})`,
    )

    // Undo removes the door on the server; redo brings back the same id.
    await gmPage.getByTestId('wall-undo').click()
    await waitForState(gmPage, `Object.keys(s.walls).length === 1`, 'the undo')
    await gmPage.getByTestId('wall-redo').click()
    await waitForState(gmPage, `s.walls[${JSON.stringify(door.id)}] !== undefined`, 'the redo')
    await waitForState(
      playerPage,
      `s.walls[${JSON.stringify(door.id)}] !== undefined`,
      'the door on the player',
    )
    console.log('• drew a door with Alt placement; undo and redo round-trip through the server')

    // The player cannot drag the Ogre through the closed door.
    await playerPage.getByTestId('tool-fit').click()
    const blockedFrom = await tokenCenter(playerPage, ogre.id)
    const throughDoor = await worldClient(playerPage, { x: ogreNow.x + 400, y: ogreNow.y })
    await drag(playerPage, blockedFrom, throughDoor, 12)
    // The drag itself stops at the last cell before the door, so the move the
    // client sends is legal: no server error, and the Ogre stays on this side.
    await playerPage.waitForTimeout(600)
    const blocked = tokenNamed((await readState(gmPage))!, 'Ogre')!
    assert(blocked.x < doorX, `the Ogre walked through a closed door (x=${blocked.x})`)
    assert(blocked.x >= ogreNow.x, `the Ogre moved backwards (x=${blocked.x})`)
    await waitForState(
      playerPage,
      `s.tokens[${JSON.stringify(ogre.id)}].x === ${blocked.x}`,
      'the player agreeing with the GM on where the Ogre stopped',
    )
    const problem = (await readState(playerPage))!.problem
    assert(!problem || !/door/i.test(problem), `the blocked drag still raised: ${problem}`)
    console.log(
      `• a closed door stopped the player drag at x=${blocked.x.toFixed(0)}, short of the door`,
    )

    // The GM leaves the wall tool and taps the door handle; the player sees it open.
    await gmPage.keyboard.press('Escape')
    await gmPage.keyboard.press('Escape')
    await waitForState(
      gmPage,
      `!document.querySelector('[data-testid="wall-panel"]')`,
      'leaving the wall tool',
    )
    const handle = await worldClient(gmPage, { x: doorX, y: ogreNow.y })
    // The player's rejected drag streamed previews to the GM, which keep the
    // Ogre drawn on the door for up to 1.4 s; let them expire before tapping.
    await gmPage.waitForTimeout(1500)
    await gmPage.mouse.click(handle.x, handle.y)
    await waitForState(
      playerPage,
      `s.walls[${JSON.stringify(door.id)}].open === true`,
      'the door opening for the player',
    )

    const openFrom = await tokenCenter(playerPage, ogre.id)
    await drag(
      playerPage,
      openFrom,
      await worldClient(playerPage, { x: ogreNow.x + 400, y: ogreNow.y }),
      12,
    )
    const walkedThrough = await waitFor(
      async () => {
        const token = tokenNamed((await readState(gmPage))!, 'Ogre')
        return token && token.x > doorX ? token : null
      },
      'the Ogre to pass the open door',
      5000,
    )
    console.log(
      `• GM opened the door with its handle; the player walked through to x=${walkedThrough.x.toFixed(0)}`,
    )

    // Double-click on empty map fits the camera (double-tap on touch).
    await gmPage.evaluate(() => window.__vtt?.zoom(2.5))
    const zoomedScale = (await gmPage.evaluate(() => window.__vtt?.camera()))!.scale
    const gmRect = await canvasRect(gmPage)
    const emptySpot = { x: gmRect.left + 40, y: gmRect.top + gmRect.height - 40 }
    await gmPage.mouse.click(emptySpot.x, emptySpot.y)
    await gmPage.waitForTimeout(60)
    await gmPage.mouse.click(emptySpot.x, emptySpot.y)
    await gmPage.waitForFunction(
      (before) => (window.__vtt?.camera().scale ?? before) < before,
      zoomedScale,
      { timeout: 3000 },
    )
    console.log('• double-tap on empty map fits the view')

    /* ----------------------- Phase 5: lighting and shadows ---------------- */

    // Back to the default darkness. Frame both views on the Ogre the same way.
    await setAmbient(0)
    await waitForState(playerPage, `s.scene.ambientLight === 0`, 'darkness on the player')
    const litOgre = tokenNamed((await readState(gmPage))!, 'Ogre')!
    const frameOn = async (page: Page) => {
      await page.evaluate(
        ({ x, y }) => {
          const vtt = window.__vtt
          if (!vtt) return
          const size = vtt.screenSize()
          vtt.setCamera(330 - x * 0.2, size.height / 2 - y * 0.2, 0.2)
        },
        { x: litOgre.x, y: litOgre.y },
      )
      await page.waitForTimeout(150)
    }
    const playerPanelToggle = playerPage.getByTestId('toggle-sidebar')
    if ((await playerPanelToggle.getAttribute('aria-pressed')) === 'true') {
      await playerPanelToggle.click()
    }
    await frameOn(playerPage)
    const darkProbe = { x: litOgre.x - 1600, y: litOgre.y }
    const darkBefore = await luminanceAt(playerPage, await worldClient(playerPage, darkProbe))
    assert(darkBefore < 12, `the player's map is not dark by default (luminance ${darkBefore})`)

    // The GM gives the Ogre a torch from its panel; the player sees light around it.
    const gmOgreAt = await tokenCenter(gmPage, ogre.id)
    await gmPage.mouse.click(gmOgreAt.x, gmOgreAt.y)
    await sidebar.getByTestId('token-light-torch').click()
    await waitForState(
      playerPage,
      `s.tokens[${JSON.stringify(ogre.id)}].light?.enabled === true`,
      'the torch on the player',
    )
    // The token's own light controls: a 60 ft reach reaches the player, then
    // back to the torch's 30 ft for the shadow checks below.
    const torchRadius = (await readState(playerPage))!.tokens[ogre.id]!.light!.radius
    await sidebar.getByTestId('token-light-radius-60').click()
    await waitForState(
      playerPage,
      `Math.abs(s.tokens[${JSON.stringify(ogre.id)}].light.radius - ${torchRadius * 2}) < 0.5`,
      'the 60 ft token light on the player',
    )
    await sidebar.getByTestId('token-light-radius-30').click()
    await waitForState(
      playerPage,
      `Math.abs(s.tokens[${JSON.stringify(ogre.id)}].light.radius - ${torchRadius}) < 0.5`,
      'the torch reach restored',
    )
    // A closed door 300 px east of the Ogre, inside the torch's 30 ft.
    const shadowDoorId = 'wal_00000000000000005e55'
    await gmPage.evaluate(
      ({ id, x, y }) =>
        window.__vtt?.send('walls:batch', {
          put: [
            {
              id,
              points: [
                [x + 300, y - 450],
                [x + 300, y + 450],
              ],
              kind: 'door',
              open: false,
              blocksLight: true,
              blocksMove: true,
            },
          ],
          del: [],
        }),
      { id: shadowDoorId, x: litOgre.x, y: litOgre.y },
    )
    await waitForState(
      playerPage,
      `s.walls[${JSON.stringify(shadowDoorId)}] !== undefined`,
      'the shadow door',
    )
    await playerPage.waitForTimeout(200)

    const litProbe = { x: litOgre.x - 350, y: litOgre.y }
    const shadowProbe = { x: litOgre.x + 650, y: litOgre.y }
    const lit = await luminanceAt(playerPage, await worldClient(playerPage, litProbe))
    const shadowed = await luminanceAt(playerPage, await worldClient(playerPage, shadowProbe))
    const far = await luminanceAt(playerPage, await worldClient(playerPage, darkProbe))
    console.log(
      `  player luminance: lit ${lit.toFixed(1)}, behind the door ${shadowed.toFixed(1)}, beyond the torch ${far.toFixed(1)}`,
    )
    assert(lit > 30, `the torch does not light the floor (luminance ${lit})`)
    assert(shadowed < 12, `light leaks through a closed door (luminance ${shadowed})`)
    assert(far < 12, `the map is lit beyond the torch (luminance ${far})`)

    // Opening the door lets the light through on the next frame.
    await gmPage.evaluate(
      (id) => window.__vtt?.send('door:toggle', { id, open: true }),
      shadowDoorId,
    )
    await waitForState(
      playerPage,
      `s.walls[${JSON.stringify(shadowDoorId)}].open === true`,
      'the door opening',
    )
    await playerPage.waitForTimeout(120)
    const doorOpenLum = await luminanceAt(playerPage, await worldClient(playerPage, shadowProbe))
    assert(doorOpenLum > 18, `opening the door did not light the room (luminance ${doorOpenLum})`)
    await gmPage.evaluate(
      (id) => window.__vtt?.send('door:toggle', { id, open: false }),
      shadowDoorId,
    )
    await waitForState(
      playerPage,
      `s.walls[${JSON.stringify(shadowDoorId)}].open === false`,
      'the door closing',
    )
    console.log(
      `• torch lights the floor, a closed door casts a shadow, opening it lights the room (${doorOpenLum.toFixed(1)})`,
    )

    // The GM sees the same dark corner dimmed, not black; in player preview it is black.
    await frameOn(gmPage)
    const gmDim = await luminanceAt(gmPage, await worldClient(gmPage, darkProbe))
    await gmPage.keyboard.press('l')
    await gmPage.waitForTimeout(150)
    const gmPreview = await luminanceAt(gmPage, await worldClient(gmPage, darkProbe))
    // The map art here is dark, so judge the GM view against the player preview
    // of the same pixels rather than against an absolute level.
    assert(
      gmDim > 8 && gmDim > gmPreview + 6,
      `the GM view is not a legible dimmed map (luminance ${gmDim}, preview ${gmPreview})`,
    )
    assert(gmPreview < 12, `player preview still shows the dark map (luminance ${gmPreview})`)

    // Same geometry on both clients: the Ogre's torch polygon is identical.
    const torchKey = `tok:${ogre.id}`
    const gmPolygon = await gmPage.evaluate((key) => window.__vtt?.lightPolygons()[key], torchKey)
    const playerPolygon = await playerPage.evaluate(
      (key) => window.__vtt?.lightPolygons()[key],
      torchKey,
    )
    assert(gmPolygon && gmPolygon.length > 4, 'the GM has no torch polygon')
    assert(
      JSON.stringify(gmPolygon) === JSON.stringify(playerPolygon),
      'the GM and the player computed different shadows',
    )
    await gmPage.keyboard.press('l')
    console.log(
      `• GM sees the dark map dimmed (${gmDim.toFixed(1)}), black in player preview; both clients share one ${gmPolygon.length}-point polygon`,
    )

    // A monster in the dark is invisible to the player: no ring, no tap.
    const goblinId = tokenNamed((await readState(gmPage))!, 'Goblin')!.id
    await gmPage.evaluate(({ id, x, y }) => window.__vtt?.send('token:move', { id, x, y }), {
      id: goblinId,
      x: darkProbe.x,
      y: darkProbe.y,
    })
    await waitForState(
      gmPage,
      `Math.abs(s.tokens[${JSON.stringify(goblinId)}].x - ${darkProbe.x}) < 150`,
      'the Goblin moving into the dark',
    )
    // Server-side fog: the player's browser does not even hold the token.
    await waitForState(
      playerPage,
      `s.tokens[${JSON.stringify(goblinId)}] === undefined`,
      'the Goblin leaving the player state',
    )
    const goblinAt = await worldClient(playerPage, darkProbe)
    await playerPage.mouse.click(goblinAt.x, goblinAt.y)
    await playerPage.waitForTimeout(150)
    assert(
      !(await readState(playerPage))!.selectedTokenIds.includes(goblinId),
      'the player selected a monster hidden in the dark',
    )
    assert(
      (await luminanceAt(playerPage, goblinAt)) < 12,
      'the monster in the dark is drawn on the player screen',
    )
    console.log(
      '• a monster in the dark is never sent to the player: absent from their state, black, unselectable',
    )

    // The GM places a fixed light with the light tool, drags it, and it moves.
    await gmPage.keyboard.press('i')
    await gmPage.getByTestId('light-panel').waitFor()
    await frameOn(gmPage)
    const placeAt = { x: litOgre.x - 900, y: litOgre.y + 400 }
    const placeClient = await worldClient(gmPage, placeAt)
    await gmPage.mouse.click(placeClient.x, placeClient.y)
    await waitForState(gmPage, `Object.keys(s.lights).length === 1`, 'the placed light')
    await gmPage.waitForTimeout(150)
    const placed = await gmPage.evaluate(
      () => Object.values(window.__vtt!.state().lights)[0] as { id: string; x: number; y: number },
    )
    const placedClient = await worldClient(gmPage, placed)
    await drag(gmPage, placedClient, { x: placedClient.x + 60, y: placedClient.y }, 10)
    await waitForState(
      gmPage,
      `Object.values(s.lights)[0].x > ${placed.x + 150}`,
      'the dragged light',
    )
    await gmPage.getByTestId('light-selected').waitFor()
    await gmPage.keyboard.press('Escape')
    await gmPage.keyboard.press('Escape')
    console.log('• GM placed a fixed light with the light tool and dragged it')

    // A lost WebGL context on the player rebuilds the lightmap.
    const lost = await playerPage.evaluate(async () => {
      const canvas = document.querySelector('.vtt-stage canvas')
      if (!(canvas instanceof HTMLCanvasElement)) return false
      const gl = canvas.getContext('webgl2') ?? canvas.getContext('webgl')
      const extension = gl?.getExtension('WEBGL_lose_context')
      if (!extension) return false
      extension.loseContext()
      await new Promise((resolve) => setTimeout(resolve, 300))
      extension.restoreContext()
      return true
    })
    if (lost) {
      await playerPage.waitForFunction(
        () => document.querySelector('.vtt-stage')?.getAttribute('data-context-lost') === 'false',
        undefined,
        { timeout: 5000 },
      )
      await frameOn(playerPage)
      await playerPage.waitForTimeout(400)
      const relit = await luminanceAt(playerPage, await worldClient(playerPage, litProbe))
      assert(relit > 30, `the lightmap did not come back after a lost context (luminance ${relit})`)
      console.log(
        `• the player's lightmap rebuilt after a lost WebGL context (${relit.toFixed(1)})`,
      )
    } else {
      console.log('• (WEBGL_lose_context unavailable; skipped the context-loss check)')
    }

    // Daylight again: the player gets the Goblin back as a normal patch.
    await setAmbient(1)
    await waitForState(
      playerPage,
      `s.tokens[${JSON.stringify(goblinId)}] !== undefined`,
      'the Goblin returning to the player in daylight',
    )

    /* --------------------------- Phase 6: dice ---------------------------- */

    const overlayLoaded = (page: Page) =>
      page.evaluate(() =>
        performance
          .getEntriesByType('resource')
          .some((entry) => /\/assets\/overlay-[^/]+\.js$/.test(entry.name)),
      )
    assert(!(await overlayLoaded(playerPage)), 'the dice module loaded before anyone rolled')

    // The player picks emerald dice and rolls a d20 from the tray (R opens it).
    await playerPage.locator('.vtt-stage canvas').click({ position: { x: 5, y: 5 } })
    await playerPage.keyboard.press('r')
    await playerPage.getByTestId('dice-tray').waitFor()
    await playerPage.getByTestId('dice-theme-emerald').click()
    await waitForState(
      gmPage,
      `s.members[${JSON.stringify(playerMember.id)}].diceTheme === 'emerald'`,
      'the player dice theme on the GM',
    )
    const rollsBefore = (await readState(gmPage))!.rolls.length
    await playerPage.getByTestId('dice-d20').click()
    await playerPage.locator('.dice-overlay').waitFor({ timeout: 5000 })
    assert(await overlayLoaded(playerPage), 'the dice chunk was not loaded on demand')
    await waitForState(gmPage, `s.rolls.length > ${rollsBefore}`, 'the roll on the GM')
    const firstRoll = (await readState(gmPage))!.rolls.at(-1)!
    assert(firstRoll.memberId === playerMember.id, 'the roll is not attributed to the player')
    assert(firstRoll.theme === 'emerald', `the GM sees ${firstRoll.theme} dice, not emerald`)
    // The card appears when the dice land: same total on both screens.
    const playerCard = playerPage.locator(`.dice-card [data-roll-id="${firstRoll.id}"] .roll-total`)
    const gmCard = gmPage.locator(`.dice-card [data-roll-id="${firstRoll.id}"] .roll-total`)
    await playerCard.waitFor({ timeout: 6000 })
    await gmCard.waitFor({ timeout: 6000 })
    assert(
      (await playerCard.innerText()) === String(firstRoll.total) &&
        (await gmCard.innerText()) === String(firstRoll.total),
      'the result cards disagree with the server roll',
    )
    // The 3D tray tears itself down once the dice have rested.
    await playerPage.locator('.dice-overlay').waitFor({ state: 'detached', timeout: 6000 })
    assert(
      !(await playerPage.evaluate(() => window.__vtt?.diceActive())),
      'the dice overlay kept its WebGL context after the roll',
    )
    console.log(
      `• player rolled d20 = ${firstRoll.total} in emerald; both cards agree; the dice chunk loaded on demand and the tray tore down`,
    )

    // Advantage keeps the higher of two d20s.
    await playerPage.getByTestId('dice-mode-advantage').click()
    await playerPage.getByTestId('dice-d20').click()
    await waitForState(gmPage, `s.rolls.length > ${rollsBefore + 1}`, 'the advantage roll')
    const advantage = (await readState(gmPage))!.rolls.at(-1)!
    assert(advantage.formula === '2d20kh1', `advantage rolled ${advantage.formula}`)
    const keptDie = advantage.dice.find((die) => !die.dropped)!
    assert(
      advantage.dice.filter((die) => die.dropped).length === 1 &&
        keptDie.face === Math.max(...advantage.dice.map((die) => die.face)) &&
        advantage.total === keptDie.face,
      'advantage did not keep the higher die',
    )
    await playerPage.getByTestId('dice-mode-normal').click()

    // A secret GM roll never reaches the player.
    await gmPage.locator('.vtt-stage canvas').click({ position: { x: 5, y: 5 } })
    await gmPage.getByTestId('tool-dice').click()
    await gmPage.getByTestId('dice-secret').check()
    await gmPage.getByTestId('dice-d6').click()
    await waitForState(gmPage, `s.rolls.some((r) => r.secret)`, 'the secret roll on the GM')
    const secretRoll = (await readState(gmPage))!.rolls.find((roll) => roll.secret)!
    await playerPage.waitForTimeout(600)
    assert(
      !(await playerPage.evaluate(
        (id) => window.__vtt?.allRolls().some((roll) => roll.id === id),
        secretRoll.id,
      )),
      'a secret GM roll reached the player',
    )
    await gmPage.getByTestId('dice-secret').uncheck()
    await gmPage.getByTestId('tool-dice').click()
    await playerPage.keyboard.press('Escape')
    console.log(
      `• advantage kept ${keptDie.face} of [${advantage.dice.map((d) => d.face).join(', ')}]; a secret GM roll stayed off the player`,
    )

    /* -------------------------- Phase 9: table play ------------------------ */

    const ogreId = ogre.id
    const goblinTokenId = tokenNamed((await readState(gmPage))!, 'Goblin')!.id

    // Fog, live: in the dark the Goblin is not sent; it arrives when the
    // Ogre's torch reaches it and leaves again when it steps back out.
    await setAmbient(0)
    const ogreAt = tokenNamed((await readState(gmPage))!, 'Ogre')!
    const send = (name: string, payload: unknown) =>
      gmPage.evaluate(({ n, p }) => window.__vtt?.send(n, p), { n: name, p: payload })
    await send('token:move', { id: goblinTokenId, x: ogreAt.x - 2000, y: ogreAt.y })
    await waitForState(
      playerPage,
      `s.tokens[${JSON.stringify(goblinTokenId)}] === undefined`,
      'the Goblin hidden',
    )
    await send('token:move', { id: goblinTokenId, x: ogreAt.x - 400, y: ogreAt.y })
    await waitForState(
      playerPage,
      `s.tokens[${JSON.stringify(goblinTokenId)}] !== undefined`,
      'the Goblin stepping into the torchlight',
    )
    await send('token:move', { id: goblinTokenId, x: ogreAt.x - 2000, y: ogreAt.y })
    await waitForState(
      playerPage,
      `s.tokens[${JSON.stringify(goblinTokenId)}] === undefined`,
      'the Goblin stepping back into the dark',
    )
    await setAmbient(1)
    await waitForState(
      playerPage,
      `s.tokens[${JSON.stringify(goblinTokenId)}] !== undefined`,
      'daylight',
    )
    console.log(
      '• fog follows the torch live: the Goblin is sent as it steps into the light and withdrawn as it leaves',
    )

    // Combat: the GM starts it for the two tokens; the player rolls for the
    // Ogre (they own it), the GM for the foes; turns advance; combat ends.
    await gmPage.evaluate((ids) => window.__vtt?.select(ids), [ogreId, goblinTokenId])
    await gmPage.getByTestId('tool-combat').click()
    await playerPage.getByTestId('initiative').waitFor()
    await playerPage.getByTestId('initiative-roll-mine').click()
    await waitForState(
      gmPage,
      `s.sessionState.combat.entries.some((e) => e.tokenId === ${JSON.stringify(ogreId)} && e.initiative !== null)`,
      'the player initiative roll',
    )
    await gmPage.getByTestId('initiative-roll-foes').click()
    await waitForState(
      gmPage,
      `s.sessionState.combat.entries.every((e) => e.initiative !== null)`,
      'the foe roll',
    )
    const order = (
      await gmPage.evaluate(() => window.__vtt!.state().sessionState.combat!.entries)
    ).map((entry) => `${entry.name} ${entry.initiative}`)
    await gmPage.getByTestId('initiative-next').click()
    await gmPage.getByTestId('initiative-next').click()
    await waitForState(playerPage, `s.sessionState.combat.round === 2`, 'round 2 on the player')
    await gmPage.getByTestId('initiative-end').click()
    await playerPage.getByTestId('initiative').waitFor({ state: 'detached' })
    console.log(
      `• combat ran: order ${order.join(', ')}; two turns reached round 2 on both screens; ended`,
    )

    // HP: the GM sets the Ogre's max HP, the player (its owner) takes 5 damage.
    const gmOgre = await tokenCenter(gmPage, ogreId)
    await gmPage.mouse.click(gmOgre.x, gmOgre.y)
    await sidebar.getByTestId('token-hp-max').fill('20')
    await sidebar.getByTestId('token-hp-max').press('Enter')
    await waitForState(
      playerPage,
      `s.tokens[${JSON.stringify(ogreId)}].stats.maxHp === 20`,
      'max HP on the player',
    )
    await playerPage.evaluate((id) => window.__vtt?.select([id]), ogreId)
    const playerToggle = playerPage.getByTestId('toggle-sidebar')
    if ((await playerToggle.getAttribute('aria-pressed')) === 'false') await playerToggle.click()
    await playerPage.getByTestId('token-hp-minus5').click()
    await waitForState(
      gmPage,
      `s.tokens[${JSON.stringify(ogreId)}].stats.hp === 15`,
      'the damage on the GM',
    )
    console.log('• HP: the GM set 20 max, the owner took 5 damage, the GM sees 15/20')

    // Chat: a public line and a whisper; the GM sees both, the whisper marked.
    await playerPage.getByTestId('chat-input').fill('I listen at the door.')
    await playerPage.getByTestId('chat-send').click()
    await playerPage.getByTestId('chat-whisper').check()
    await playerPage.getByTestId('chat-input').fill('I pocket the ruby.')
    await playerPage.getByTestId('chat-send').click()
    await gmPage.getByTestId('chat-list').getByText('I pocket the ruby.').waitFor()
    const whisperLine = gmPage.getByTestId('chat-line').filter({ hasText: 'I pocket the ruby.' })
    // innerText is the rendered text, and the badge is styled uppercase.
    assert(/to gm/i.test(await whisperLine.innerText()), 'the whisper is not marked for the GM')
    console.log('• chat: a public line and a whisper reached the GM, the whisper marked')

    // Handouts: the GM uploads one, shows it; the player sees the image, puts
    // it away, brings it back; the GM hides it.
    const handoutPng = solidPng(240, 160, [214, 196, 150])
    await gmPage
      .getByTestId('handout-upload')
      .setInputFiles({ name: 'letter.png', mimeType: 'image/png', buffer: handoutPng })
    const showButton = gmPage.locator('[data-testid^="handout-show-"]').first()
    await showButton.waitFor()
    await showButton.click()
    const image = playerPage.getByTestId('handout-image')
    await image.waitFor()
    await playerPage.waitForFunction(
      () =>
        (document.querySelector('[data-testid="handout-image"]') as HTMLImageElement | null)
          ?.naturalWidth! > 0,
    )
    await playerPage.getByTestId('handout-close').click()
    await playerPage.getByTestId('handout-reopen').click()
    await image.waitFor()
    await gmPage.getByTestId('handout-hide').click()
    await playerPage.getByTestId('handout-view').waitFor({ state: 'detached' })
    console.log('• handout: shown to the player, put away and reopened, hidden by the GM')

    // Recap: the GM's download has the rolls and the chat, whisper included.
    const recap = await gmPage.request.get(`${base}/api/sessions/${sessionId}/recap`)
    const recapText = await recap.text()
    assert(recap.ok() && recapText.includes('I listen at the door.'), 'the recap misses the chat')
    assert(recapText.includes('_(to the GM)_: I pocket the ruby.'), 'the recap misses the whisper')
    assert(
      /🎲 \*\*Ara\*\* Initiative: Ogre/.test(recapText),
      'the recap misses the initiative roll',
    )
    console.log(
      `• recap: ${recapText.split('\n').filter((line) => line.startsWith('- ')).length} log lines downloaded as Markdown`,
    )

    // Export, then import through the Home page.
    const exported = await gmPage.request.get(`${base}/api/campaigns/${campaignId}/export`)
    assert(exported.ok(), `export failed (${exported.status()})`)
    const zip = await exported.body()
    const home = await gmPage.context().newPage()
    watchConsole(home, 'gm-home', errors)
    await home.goto(`${base}/`)
    await home
      .getByTestId('campaign-import')
      .setInputFiles({ name: 'e2e.vtt.zip', mimeType: 'application/zip', buffer: zip })
    await home.getByTestId('import-done').waitFor({ timeout: 20_000 })
    const imported = await home.getByTestId('import-done').innerText()
    console.log(`• export/import: ${(zip.length / 1024).toFixed(0)} KB archive; ${imported}`)

    /* ------------------------------ persistence -------------------------- */

    const gmBeforeReload = await readState(gmPage)
    assert(gmBeforeReload, 'no GM state before reload')
    const wallsBeforeReload = JSON.stringify(
      Object.values(gmBeforeReload.walls).sort((a, b) => a.id.localeCompare(b.id)),
    )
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
    assert(
      JSON.stringify(Object.values(gmReloaded.walls).sort((a, b) => a.id.localeCompare(b.id))) ===
        wallsBeforeReload,
      'the occluder set changed across a reload',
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
      tokenNamed(playerReloaded, 'Ogre')?.x === walkedThrough.x,
      'player token position did not persist',
    )
    console.log(
      '• reload kept the map, hex grid, conditions, seat, token positions and walls byte-for-byte',
    )

    /* -------------------------------- kick -------------------------------- */

    const bramContext = await browser.newContext({ viewport: { width: 1024, height: 768 } })
    contexts.push(bramContext)
    await installTranspileShim(bramContext)
    const bramPage = await bramContext.newPage()
    // The refused rejoin is the point of the test; its 403 is expected.
    watchConsole(bramPage, 'bram', errors, [/status of 403/])
    await bramPage.goto(`${base}/j/${inviteCode}`)
    await bramPage.getByLabel('Your name at the table').fill('Bram')
    await bramPage.getByRole('button', { name: 'Join the table' }).click()
    await bramPage.locator('.table-status .conn-live').waitFor()

    await waitForState(
      gmPage,
      `Object.values(s.members).some((m) => m.displayName === 'Bram')`,
      'Bram in the GM roster',
    )
    const bram = Object.values((await readState(gmPage))!.members).find(
      (member) => member.displayName === 'Bram',
    )!
    const kick = gmPage.getByTestId(`kick-${bram.id}`)
    await kick.scrollIntoViewIfNeeded()
    await kick.click()
    await kick.click()
    await bramPage.locator('.table-ended', { hasText: 'removed' }).waitFor({ timeout: 5000 })
    await waitForState(
      playerPage,
      `s.members[${JSON.stringify(bram.id)}] === undefined`,
      'Bram leaving the player roster',
    )

    // Same device, same invite: refused.
    await bramPage.goto(`${base}/j/${inviteCode}`)
    await bramPage.getByLabel('Your name at the table').fill('Bram')
    await bramPage.getByRole('button', { name: 'Join the table' }).click()
    await bramPage.getByText('The GM removed you from this table.').waitFor({ timeout: 5000 })
    console.log('• GM kicked Bram (two taps); the same device cannot rejoin with the link')
    // A third live page halves headless Chromium's rAF cadence; close it so
    // the perf sample below measures the stage, not the compositor.
    await bramContext.close()

    /* ------------------------------- screenshots ------------------------- */

    if (process.env.E2E_SCREENSHOTS !== '0') {
      const assets = path.join(repoRoot, 'docs/assets')
      // The lighting shots are of a dark scene.
      await setAmbient(0)
      await gmPage.evaluate((id) => window.__vtt?.select([id]), ogre.id)
      await gmPage.getByTestId('tool-fit').click()
      await gmPage.waitForTimeout(250)
      await gmPage.screenshot({ path: path.join(assets, 'phase5-gm.png') })
      await gmPage.keyboard.press('w')
      await gmPage.getByTestId('wall-panel').waitFor()
      await gmPage.waitForTimeout(250)
      await gmPage.screenshot({ path: path.join(assets, 'phase4-gm.png') })
      await gmPage.keyboard.press('Escape')

      // A reload resets the panel to open; only toggle when it is closed.
      const playerPanel = playerPage.getByTestId('toggle-sidebar')
      if ((await playerPanel.getAttribute('aria-pressed')) === 'false') await playerPanel.click()
      await playerPage.getByTestId('tool-fit').click()
      await playerPage.evaluate((id) => window.__vtt?.select([id]), ogre.id)
      await playerPage.waitForTimeout(250)
      await playerPage.screenshot({ path: path.join(assets, 'phase5-player.png') })
      // Dice: catch them resting, the moment the result card appears.
      await playerPage.keyboard.press('r')
      await playerPage.getByTestId('dice-tray').waitFor()
      await playerPage.getByTestId('dice-mod-plus').click()
      await playerPage.getByTestId('dice-mode-advantage').click()
      await playerPage.getByTestId('dice-d20').click()
      await playerPage.getByTestId('dice-d6').click()
      await playerPage.locator('.dice-card').last().waitFor({ timeout: 8000 })
      await playerPage.waitForTimeout(150)
      await playerPage.screenshot({ path: path.join(assets, 'phase6-dice.png') })
      await playerPage.getByTestId('dice-mode-normal').click()
      await playerPage.getByTestId('dice-mod-minus').click()
      await playerPage.keyboard.press('Escape')
      // Phase 9: a fight in progress (initiative, HP bars, the log), in daylight.
      await setAmbient(1)
      await gmPage.evaluate(
        (ids) => window.__vtt?.select(ids),
        [ogre.id, tokenNamed((await readState(gmPage))!, 'Goblin')!.id],
      )
      await gmPage.getByTestId('tool-combat').click()
      await gmPage.getByTestId('initiative-roll-foes').click()
      await playerPage.getByTestId('initiative-roll-mine').click()
      await waitForState(
        gmPage,
        `s.sessionState.combat && s.sessionState.combat.entries.every((e) => e.initiative !== null)`,
        'initiative for the screenshot',
      )
      // These two show the default language.
      await gmPage.getByTestId('language-es').click()
      await playerPage.getByTestId('language-es').click()
      await gmPage.getByTestId('tool-fit').click()
      await gmPage.waitForTimeout(2500) // let the dice settle and leave
      await gmPage.screenshot({ path: path.join(assets, 'phase9-gm.png') })
      await playerPage.getByTestId('tool-fit').click()
      await playerPage.waitForTimeout(300)
      await playerPage.screenshot({ path: path.join(assets, 'phase9-player.png') })
      await gmPage.getByTestId('language-en').click()
      await playerPage.getByTestId('language-en').click()
      await gmPage.getByTestId('initiative-end').click()
      await playerPage.getByTestId('initiative').waitFor({ state: 'detached' })
      console.log(
        '• screenshots written to docs/assets/phase4-gm.png, phase5-*.png, phase6-dice.png and phase9-*.png',
      )
    }

    if (!quick && !skipPerf) {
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
      // On battery, Chromium/macOS may cap a headless run at 30 fps regardless of
      // the page (the bench above is the renderer's own cost). Lower the bar with
      // E2E_MIN_FPS=25 when running unplugged.
      const minFps = Number(process.env.E2E_MIN_FPS ?? 40)
      assert(
        perf.fps >= minFps,
        `the stage only reached ${perf.fps} fps with 100 tokens while the camera moved ` +
          `(minimum ${minFps}; on battery, try E2E_MIN_FPS=25)`,
      )
      assert(
        sampledFrames > 30,
        `the stage rendered only ${sampledFrames} frames during the sample`,
      )
      console.log(
        `• 100-token acceptance: ${benchAfter.ms} ms/frame, ${perf.fps} fps, ` +
          `${perf.tokens} tokens, ${perf.textures} textures, DPR ${perf.dpr}`,
      )

      /* ----------------------------- 2000-segment perf ---------------------- */

      // NFR-3: up to 2000 wall segments. 400 five-segment strokes in one batch.
      await gmPage.waitForTimeout(10_500)
      const wallsBefore = wallCount(await readState(gmPage))
      await gmPage.evaluate(() => {
        const vtt = window.__vtt
        if (!vtt) return
        const put = []
        for (let index = 0; index < 400; index++) {
          const x = 150 + (index % 20) * 285
          const y = 150 + Math.floor(index / 20) * 160
          put.push({
            points: [
              [x, y],
              [x + 60, y],
              [x + 60, y + 50],
              [x + 120, y + 50],
              [x + 120, y + 100],
              [x + 180, y + 100],
            ],
            kind: index % 7 === 0 ? 'door' : 'wall',
            open: false,
            blocksLight: true,
            blocksMove: true,
          })
        }
        vtt.send('walls:batch', { put, del: [] })
      })
      await waitForState(
        gmPage,
        `Object.keys(s.walls).length >= ${wallsBefore + 400}`,
        'the 2000-segment wall set',
        15_000,
      )
      await gmPage.waitForFunction(
        (expected) => (window.__vtt?.perf().walls ?? 0) >= expected,
        wallsBefore + 400,
        { timeout: 10_000, polling: 50 },
      )
      await gmPage.keyboard.press('w')
      const wallBench = await gmPage.evaluate(() => {
        const vtt = window.__vtt
        if (!vtt) return null
        vtt.fit()
        return vtt.bench(60)
      })
      await gmPage.keyboard.press('Escape')
      assert(wallBench, 'no renderer bench with walls')
      console.log(
        `• 2000-segment acceptance: ${wallBench.ms} ms/frame with ${wallsBefore + 400} strokes ` +
          `and ${perf.tokens} tokens in the wall tool`,
      )
      assert(
        wallBench.ms <= 16.7,
        `the renderer took ${wallBench.ms} ms per frame with 2000 wall segments`,
      )

      /* ------------------------------ 12-light perf ------------------------ */

      // NFR-3: 12 lights over the 2000-segment dungeon, as the player sees it
      // (in the dark: in daylight the lighting layer is off).
      await setAmbient(0)
      await gmPage.waitForTimeout(10_500)
      const lightsBefore = Object.keys((await readState(gmPage))!.lights).length
      await gmPage.evaluate((count) => {
        const vtt = window.__vtt
        if (!vtt) return
        for (let index = 0; index < count; index++) {
          vtt.send('light:save', {
            light: {
              x: 500 + (index % 4) * 1400,
              y: 500 + Math.floor(index / 4) * 1100,
              radius: 900,
              color: index % 2 ? '#ffb35c' : '#d6e6ff',
              intensity: 1,
              enabled: true,
            },
          })
        }
      }, 12 - lightsBefore)
      await waitForState(gmPage, `Object.keys(s.lights).length >= 12`, 'the 12 lights')
      await gmPage.evaluate(() => {
        window.__vtt?.preview(true)
        window.__vtt?.fit()
      })
      await gmPage.waitForFunction(() => (window.__vtt?.lighting().lights ?? 0) >= 12, undefined, {
        timeout: 10_000,
      })
      const lightBench = await gmPage.evaluate(() => window.__vtt?.bench(60))
      const lighting = await gmPage.evaluate(() => window.__vtt?.lighting())
      assert(lightBench && lighting, 'no lighting bench')

      // Toggling a door recomputes only the lights near it, inside one frame budget.
      const anyDoor = await gmPage.evaluate(
        () =>
          Object.values(window.__vtt!.state().walls).find(
            (w) => (w as { kind: string }).kind === 'door',
          ) as { id: string; open: boolean },
      )
      const recomputesBefore = lighting.recomputes
      await gmPage.evaluate(
        (door) => window.__vtt?.send('door:toggle', { id: door.id, open: !door.open }),
        anyDoor,
      )
      await gmPage.waitForFunction(
        (before) => (window.__vtt?.lighting().recomputes ?? before) > before,
        recomputesBefore,
        { timeout: 5000 },
      )
      const afterDoor = await gmPage.evaluate(() => window.__vtt?.lighting())
      await gmPage.evaluate(() => window.__vtt?.preview(false))
      assert(afterDoor, 'no lighting stats after the door')
      const relit = afterDoor.recomputes - recomputesBefore
      console.log(
        `• 12-light acceptance: ${lightBench.ms} ms/frame with ${lighting.lights} lights, ` +
          `2000 segments and ${perf.tokens} tokens; a door toggle recomputed ${relit} ` +
          `light(s) in ${afterDoor.lastComputeMs} ms`,
      )
      assert(
        lightBench.ms <= 16.7,
        `the renderer took ${lightBench.ms} ms per frame with 12 lights`,
      )
      assert(
        afterDoor.lastComputeMs <= 16.7,
        `a door toggle took ${afterDoor.lastComputeMs} ms of shadow geometry`,
      )
      assert(
        relit < lighting.lights,
        'a door toggle recomputed every light instead of the nearby ones',
      )
    } else {
      console.log('• perf benches skipped (E2E_QUICK or E2E_SKIP_PERF)')
    }

    if (!quick) {
      /* ------------------------ five clients, 100 rolls --------------------- */

      // Three extra seats as bare sockets (more pages would slow headless rAF).
      type Recorder = {
        name: string
        rolls: Map<string, DebugRoll>
        socket: ReturnType<typeof connectSocket>
        token: string
      }
      const recorders: Recorder[] = []
      for (const name of ['Cora', 'Dain', 'Esk']) {
        const joined = await fetch(`${base}/api/join/${inviteCode}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            displayName: name,
            guestKey: `guest-e2e-${name.toLowerCase()}-0001`,
          }),
        })
        assert(joined.ok, `${name} could not join (${joined.status})`)
        const { memberToken } = (await joined.json()) as { memberToken: string }
        const socket = connectSocket(base, {
          path: '/socket.io',
          transports: ['websocket'],
          reconnection: false,
          auth: { token: memberToken, sessionId },
        })
        const recorder: Recorder = { name, rolls: new Map(), socket, token: memberToken }
        socket.on('roll:result', ({ roll }: { roll: DebugRoll }) =>
          recorder.rolls.set(roll.id, roll),
        )
        await new Promise<void>((resolve, reject) => {
          socket.once('connect', () => resolve())
          socket.once('connect_error', reject)
        })
        recorders.push(recorder)
      }

      // Each of the five clients rolls 20 times: 100 rolls, inside every rate budget.
      await gmPage.waitForTimeout(10_500)
      const gmBefore = new Set(
        (await gmPage.evaluate(() => window.__vtt!.allRolls())).map((r) => r.id),
      )
      const fire = (page: Page) =>
        page.evaluate(() => {
          for (let index = 0; index < 20; index++) window.__vtt?.roll('1d20+1d6')
        })
      await Promise.all([fire(gmPage), fire(playerPage)])
      let sequence = 0
      for (const recorder of recorders) {
        for (let index = 0; index < 20; index++) {
          recorder.socket.emit('roll:request', {
            requestId: `req_e2e_${recorder.name}_${(sequence++).toString().padStart(4, '0')}`,
            formula: '1d20+1d6',
            secret: false,
            label: '',
          })
        }
      }
      const fresh = async (page: Page) =>
        (await page.evaluate(() => window.__vtt!.allRolls())).filter(
          (roll) => !gmBefore.has(roll.id),
        )
      await waitFor(
        async () => ((await fresh(gmPage)).length >= 100 ? true : null),
        'the GM to receive 100 rolls',
        30_000,
      )
      await waitFor(
        async () =>
          (await fresh(playerPage)).length >= 100 && recorders.every((r) => r.rolls.size >= 100)
            ? true
            : null,
        'every client to receive 100 rolls',
        30_000,
      )
      const signature = (roll: DebugRoll) =>
        JSON.stringify([
          roll.id,
          roll.formula,
          roll.dice.map((d) => d.face),
          roll.total,
          roll.theme,
        ])
      const reference = new Map((await fresh(gmPage)).map((roll) => [roll.id, signature(roll)]))
      const views: [string, DebugRoll[]][] = [
        ['player', await fresh(playerPage)],
        ...recorders.map((r): [string, DebugRoll[]] => [r.name, [...r.rolls.values()]]),
      ]
      assert(reference.size === 100, `the GM saw ${reference.size} new rolls, not 100`)
      for (const [name, rolls] of views) {
        const mine = rolls.filter((roll) => reference.has(roll.id))
        assert(mine.length === 100, `${name} saw ${mine.length} of the 100 rolls`)
        for (const roll of mine) {
          assert(signature(roll) === reference.get(roll.id), `${name} disagrees on roll ${roll.id}`)
        }
      }
      const faces = [...reference.values()].length
      console.log(
        `• five clients (GM, player, 3 sockets) saw identical numbers for all ${faces} rolls`,
      )

      // A roll whose sender drops mid-request resolves exactly once on retry.
      await gmPage.waitForTimeout(10_500)
      const retryId = 'req_e2e_retry_0001'
      const flaky = recorders[0]!
      flaky.socket.emit('roll:request', {
        requestId: retryId,
        formula: 'd20',
        secret: false,
        label: '',
      })
      flaky.socket.disconnect()
      const again = connectSocket(base, {
        path: '/socket.io',
        transports: ['websocket'],
        reconnection: false,
        auth: { token: flaky.token, sessionId },
      })
      const retried = await new Promise<DebugRoll>((resolve, reject) => {
        again.on('roll:result', ({ roll }: { roll: DebugRoll }) => {
          if (roll.requestId === retryId) resolve(roll)
        })
        again.once('connect', () =>
          again.emit('roll:request', {
            requestId: retryId,
            formula: 'd20',
            secret: false,
            label: '',
          }),
        )
        again.once('connect_error', reject)
        setTimeout(() => reject(new Error('no answer to the retried roll')), 5000)
      })
      await gmPage.waitForTimeout(400)
      const copies = (await gmPage.evaluate(() => window.__vtt!.allRolls())).filter(
        (roll) => roll.requestId === retryId,
      )
      assert(copies.length === 1, `the retried roll exists ${copies.length} times on the GM`)
      assert(copies[0]!.id === retried.id, 'the retry returned a different roll')
      again.disconnect()
      for (const recorder of recorders) recorder.socket.disconnect()
      console.log(`• a roll retried after a dropped connection resolved once (${retried.total})`)
    } else {
      console.log('• quick mode: skipped the 100-roll comparison')
    }

    /* ------------------------ Phase 7: screen share ----------------------- */

    // Four more players join in their own browsers: five viewers with Ara.
    const viewers: { name: string; page: Page }[] = [{ name: 'Ara', page: playerPage }]
    // Quick mode shares to Ara alone; the full run adds four more browsers.
    for (const name of quick ? [] : ['Fin', 'Gale', 'Hale', 'Ivo']) {
      const context = await browser.newContext({ viewport: { width: 800, height: 600 } })
      contexts.push(context)
      await installTranspileShim(context)
      const page = await context.newPage()
      watchConsole(page, name.toLowerCase(), errors)
      await page.goto(`${base}/j/${inviteCode}`)
      await page.getByLabel('Your name at the table').fill(name)
      await page.getByRole('button', { name: 'Join the table' }).click()
      await page.locator('.table-status .conn-live').waitFor()
      await page.goto(`${base}/s/${sessionId}?debug=1`)
      await page.locator('.table-status .conn-live').waitFor()
      await waitReady(page, name)
      viewers.push({ name, page })
    }
    const viewerStats = (page: Page) => page.evaluate(() => window.__vtt!.shareStats())
    const decoded = async (page: Page) => (await viewerStats(page)).viewer?.framesDecoded ?? 0

    // The GM shares a 1280×720 test card at 8 fps (stands in for the screen picker).
    assert(await gmPage.evaluate(() => window.__vtt!.shareCanvas()), 'canvas capture unavailable')
    await gmPage.getByTestId('share-bar').waitFor()
    for (const viewer of viewers) {
      await waitFor(
        async () => ((await decoded(viewer.page)) > 10 ? true : null),
        `${viewer.name} to decode the shared screen`,
        20_000,
      )
      await viewer.page.locator('[data-testid="share-view"][data-status="live"]').waitFor()
    }
    // A socket left behind by a page navigation can linger until its ping
    // timeout and show up as one more viewer "connecting"; count connected peers.
    await waitFor(
      async () => {
        const stats = await gmPage.evaluate(() => window.__vtt!.shareStats())
        return stats.peers.filter((peer) => peer.state === 'connected').length === viewers.length
          ? true
          : null
      },
      'the GM to have every viewer connected',
      10_000,
    )
    await waitFor(
      async () =>
        (await gmPage.getByTestId('share-count').innerText()).startsWith(
          `${viewers.length} watching`,
        )
          ? true
          : null,
      'the share bar to say five are watching',
      5_000,
    )

    // Measure 4 s of steady state: GM upload across five peers, frames on a viewer.
    const sentBytes = async () =>
      (await gmPage.evaluate(() => window.__vtt!.shareStats())).peers.reduce(
        (sum, peer) => sum + peer.bytesSent,
        0,
      )
    const bytes0 = await sentBytes()
    const frames0 = await Promise.all(viewers.map((viewer) => decoded(viewer.page)))
    const started = Date.now()
    await gmPage.waitForTimeout(4000)
    const seconds = (Date.now() - started) / 1000
    const mbps = (((await sentBytes()) - bytes0) * 8) / seconds / 1_000_000
    const frames1 = await Promise.all(viewers.map((viewer) => decoded(viewer.page)))
    const fps = frames1.map((frames, index) => (frames - frames0[index]!) / seconds)
    const size = (await viewerStats(playerPage)).viewer!
    console.log(
      `  share: ${size.width}×${size.height}, viewer fps ${fps.map((f) => f.toFixed(1)).join(' / ')}, GM upload ${mbps.toFixed(2)} Mbps to ${viewers.length} viewers`,
    )
    assert(
      size.width === 1280 && size.height === 720,
      `viewers decode ${size.width}×${size.height}`,
    )
    assert(
      fps.every((f) => f >= 5),
      `a viewer fell below 5 fps (${fps.join(', ')})`,
    )
    assert(mbps < 6, `GM upload ${mbps.toFixed(2)} Mbps exceeds the 6 Mbps budget`)
    console.log(
      `• 720p share reached ${viewers.length} viewer(s) at ~${Math.round(Math.min(...fps))}+ fps with ${mbps.toFixed(2)} Mbps GM upload`,
    )

    // A viewer reloads: they get the screen back and nobody else notices.
    const othersBefore = await Promise.all(viewers.slice(1).map((viewer) => decoded(viewer.page)))
    await playerPage.reload()
    await playerPage.locator('.table-status .conn-live').waitFor()
    await waitReady(playerPage, 'player after reload')
    await waitFor(
      async () => ((await decoded(playerPage)) > 5 ? true : null),
      'the reloaded player to see the share again',
      20_000,
    )
    const othersAfter = await Promise.all(viewers.slice(1).map((viewer) => decoded(viewer.page)))
    assert(
      othersAfter.every((frames, index) => frames > othersBefore[index]!),
      'other viewers stalled while one reconnected',
    )
    assert((await gmPage.evaluate(() => window.__vtt!.shareStats())).hosting, 'the share restarted')
    console.log(
      '• a viewer reloaded and got the screen back; the share and the other viewers kept going',
    )

    // Pause freezes the last frame for everyone; resume picks up without renegotiating.
    await gmPage.getByTestId('share-pause').click()
    await gmPage.waitForTimeout(800)
    const pausedAt = await decoded(viewers.at(-1)!.page)
    await gmPage.waitForTimeout(1500)
    const stillPaused = await decoded(viewers.at(-1)!.page)
    await gmPage.getByTestId('share-pause').click()
    await waitFor(
      async () => ((await decoded(viewers.at(-1)!.page)) > stillPaused + 4 ? true : null),
      'frames after resume',
      10_000,
    )
    assert(
      stillPaused - pausedAt <= 2,
      `frames kept arriving while paused (${stillPaused - pausedAt})`,
    )
    console.log('• pause froze the picture and resume brought it back')

    if (process.env.E2E_SCREENSHOTS !== '0') {
      const ivo = viewers.at(-1)!.page
      await ivo.getByTestId('share-size').click()
      await ivo.waitForTimeout(400)
      await ivo.screenshot({ path: path.join(repoRoot, 'docs/assets/phase7-share.png') })
      await gmPage.screenshot({ path: path.join(repoRoot, 'docs/assets/phase7-gm.png') })
      console.log('• screenshots written to docs/assets/phase7-*.png')
    }

    // Stop: every viewer's panel goes away.
    await gmPage.getByTestId('share-stop').click()
    for (const viewer of viewers) {
      await viewer.page
        .locator('[data-testid="share-view"]')
        .waitFor({ state: 'detached', timeout: 5000 })
    }
    for (const viewer of viewers.slice(1)) await viewer.page.context().close()
    console.log('• stopping the share closed it for every viewer')

    /* ------------------------------ language ------------------------------ */

    // A browser that never chose gets Spanish; the switch changes the page at
    // once and the choice survives a reload.
    const spanish = await browser.newContext()
    contexts.push(spanish)
    await installTranspileShim(spanish, { english: false })
    const lobby = await spanish.newPage()
    watchConsole(lobby, 'language', errors)
    await lobby.goto(`${base}/`)
    await lobby.getByRole('heading', { name: 'Bienvenido de nuevo' }).waitFor()
    assert((await lobby.locator('html').getAttribute('lang')) === 'es', 'html lang is not es')
    await lobby.getByTestId('language-en').click()
    await lobby.getByRole('heading', { name: 'Welcome back' }).waitFor()
    await lobby.reload()
    await lobby.getByRole('heading', { name: 'Welcome back' }).waitFor()
    assert((await lobby.locator('html').getAttribute('lang')) === 'en', 'html lang is not en')
    await lobby.getByTestId('language-es').click()
    await lobby.getByRole('button', { name: 'Desbloquear' }).waitFor()
    console.log(
      '• language: Spanish by default, ES/EN switch applies at once and survives a reload',
    )

    /* ---------------------------- Phase 9: TOTP --------------------------- */

    // Enrol in the UI with a code computed from the shown key, then sign in
    // from a fresh browser: password, then the code.
    const dash = await gmPage.context().newPage()
    watchConsole(dash, 'gm-2fa', errors)
    await dash.goto(`${base}/`)
    await dash.getByTestId('totp-password').fill(PASSWORD)
    await dash.getByTestId('totp-password').press('Enter')
    const key = (await dash.getByTestId('totp-secret').innerText()).replace(/\s/g, '')
    const secretBytes = base32Decode(key)
    const nowSeconds = () => Math.floor(Date.now() / 1000)
    await dash.getByTestId('totp-code').fill(totp(secretBytes, nowSeconds()))
    await dash.getByTestId('totp-code').press('Enter')
    await dash.getByTestId('recovery-codes').waitFor()

    const fresh = await browser.newContext()
    contexts.push(fresh)
    await installTranspileShim(fresh)
    const signIn = await fresh.newPage()
    watchConsole(signIn, 'sign-in', errors, [/status of 401/])
    await signIn.goto(`${base}/`)
    await signIn.getByLabel('Password').fill(PASSWORD)
    await signIn.getByRole('button', { name: 'Unlock' }).click()
    await signIn.getByTestId('login-code').waitFor()
    // The enrolment code is spent; the next 30-second step is valid.
    await signIn.getByTestId('login-code').fill(totp(secretBytes, nowSeconds() + 30))
    await signIn.getByRole('button', { name: 'Unlock' }).click()
    await signIn.getByTestId('two-factor').waitFor()
    console.log(
      '• two-factor: enrolled in the UI; a fresh browser needed the password and a code to sign in',
    )

    /* ------------------------------ map drawing --------------------------- */

    const sectionDeps: DrawingDeps = {
      browser,
      base,
      gmContext,
      own: (context) => contexts.push(context),
      prepare: installTranspileShim,
      watch: (page, label) => watchConsole(page, label, errors),
      ready: waitReady,
      assert,
      perf: !quick && !skipPerf,
      screenshots: process.env.E2E_SCREENSHOTS === '0' ? null : path.join(repoRoot, 'docs/assets'),
    }
    const drawn = await runDrawing(sectionDeps)
    await runFog({ ...sectionDeps, screenshots: null })
    await runScenes({ ...sectionDeps, screenshots: null })

    /* ------------------------------ console check ------------------------ */

    await gmPage.waitForTimeout(300)
    if (errors.length > 0) fail(`browser errors:\n  ${errors.join('\n  ')}`)

    /* ------------------------------ restart ------------------------------- */

    // Last, because every open page notices the server going away.
    for (const context of contexts) {
      for (const page of context.pages()) await page.close()
    }
    await stopServer(server)
    await waitForDown(`${base}/api/health`)
    server = startServer()
    await waitForHttp(`${base}/api/health`)
    const after = await gmContext.newPage()
    await after.goto(`${base}/s/${drawn.sessionId}?debug=1`)
    await after.locator('.table-status .conn-live').waitFor()
    await waitReady(after, 'GM after the restart')
    const restarted = await readDrawnMap(after)
    assert(
      JSON.stringify(restarted) === JSON.stringify({ rings: drawn.rings, walls: drawn.walls }),
      'the drawn map changed across a server restart',
    )
    console.log('• the drawn map survived a server restart, floor, walls and doors')

    console.log('\n✓ Phase 3–9 and map drawing acceptance passed')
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
