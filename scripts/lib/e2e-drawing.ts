import path from 'node:path'
import type { Browser, BrowserContext, Page } from 'playwright-core'

/**
 * The map drawing section of the E2E run (doc 07 §8): a GM draws a map with
 * real mouse and touch input while a player watches, then the map outlives a
 * server restart. A module of its own because `e2e.ts` is long enough.
 */

export type DrawingDeps = {
  browser: Browser
  base: string
  gmContext: BrowserContext
  /** Registers a context for cleanup. */
  own: (context: BrowserContext) => void
  prepare: (context: BrowserContext) => Promise<void>
  watch: (page: Page, label: string) => void
  ready: (page: Page, label: string) => Promise<void>
  assert: (condition: unknown, message: string) => asserts condition
  /** Also measure a dense map (skipped in quick mode). */
  perf: boolean
  /** Where to write screenshots, or null. */
  screenshots: string | null
}

type Pair = [number, number]
type Walls = { id: string; kind: string; source: string; points: Pair[]; open: boolean }[]
type View = {
  rev: number
  rings: Pair[][]
  canUndo: boolean
  walls: Walls
  painted: number
  /** Previews on screen, the hover outline aside. */
  previews: number
  problem: string | null
}

export type DrawnMap = { sessionId: string; rings: Pair[][]; walls: Walls }

// The debug bridge, as far as this section uses it.
type Bridge = {
  ready(): boolean
  state(): {
    rev: number
    status: string
    problem: string | null
    drawing: { rings: Pair[][]; canUndo: boolean } | null
    walls: Record<string, Walls[number]>
    tokens: Record<string, { id: string; x: number; y: number; ownerMemberId: string | null }>
  }
  drawing(): { rings: number; ghosts: { state: string }[] }
  worldClient(x: number, y: number): { x: number; y: number }
  canSee(x: number, y: number): boolean
  send(name: string, payload: unknown): boolean
  fit(): void
  preview(on: boolean): void
  bench(frames?: number): { ms: number }
  lighting(): { lights: number; lastComputeMs: number; recomputes: number }
  tool(tool: string): void
}

const read = (page: Page): Promise<View> =>
  page.evaluate(() => {
    const vtt = (window as unknown as { __vtt: Bridge }).__vtt
    const state = vtt.state()
    const drawing = vtt.drawing()
    return {
      rev: state.rev,
      rings: state.drawing?.rings ?? [],
      canUndo: state.drawing?.canUndo ?? false,
      walls: Object.values(state.walls),
      painted: drawing.rings,
      previews: drawing.ghosts.filter((ghost) => ghost.state !== 'hover').length,
      problem: state.problem,
    }
  })

export async function readDrawnMap(page: Page): Promise<Pick<DrawnMap, 'rings' | 'walls'>> {
  const { rings, walls } = await read(page)
  return { rings, walls: walls.sort((a, b) => a.id.localeCompare(b.id)) }
}

const at = (page: Page, x: number, y: number) =>
  page.evaluate(
    ([wx, wy]) => (window as unknown as { __vtt: Bridge }).__vtt.worldClient(wx!, wy!),
    [x, y],
  )
const send = (page: Page, name: string, payload: unknown) =>
  page.evaluate(([n, p]) => (window as unknown as { __vtt: Bridge }).__vtt.send(n as string, p), [
    name,
    payload,
  ] as const)
const canSee = (page: Page, x: number, y: number) =>
  page.evaluate(
    ([wx, wy]) => (window as unknown as { __vtt: Bridge }).__vtt.canSee(wx!, wy!),
    [x, y],
  )

async function until(
  page: Page,
  test: (view: View) => boolean,
  timeoutMs = 5000,
): Promise<View | null> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const view = await read(page)
    if (test(view)) return view
    if (Date.now() > deadline) return null
    await page.waitForTimeout(20)
  }
}

async function drag(page: Page, points: Pair[]): Promise<void> {
  const [first, ...rest] = points
  const start = await at(page, ...first!)
  await page.mouse.move(start.x, start.y)
  await page.mouse.down()
  for (const point of rest) {
    const next = await at(page, ...point)
    await page.mouse.move(next.x, next.y)
  }
  await page.mouse.up()
}

const segments = (walls: Walls) =>
  walls
    .filter((wall) => wall.source === 'drawing')
    .reduce((sum, wall) => sum + wall.points.length - 1, 0)
const has = (rings: Pair[][], x: number, y: number) =>
  rings.some((ring) => ring.some((point) => point[0] === x && point[1] === y))

export async function runDrawing(deps: DrawingDeps): Promise<DrawnMap> {
  const { base, gmContext } = deps
  const assert: DrawingDeps['assert'] = deps.assert
  const api = async (method: string, url: string, data?: object) => {
    const response = await gmContext.request.fetch(`${base}${url}`, { method, data })
    assert(response.ok(), `${method} ${url} answered ${response.status()}`)
    return response.json()
  }

  /* ------------------------------ a drawn scene --------------------------- */

  const campaign = (await api('POST', '/api/campaigns', { name: 'Drawn Deeps', description: '' }))
    .campaign as { id: string }
  const gm = await gmContext.newPage()
  deps.watch(gm, 'drawing-gm')
  await gm.goto(`${base}/campaigns/${campaign.id}`)
  await gm.getByPlaceholder('New scene name').fill('Cellar')
  await gm.getByTestId('scene-kind').selectOption('drawn')
  await gm.getByTestId('scene-cols').fill('20')
  await gm.getByTestId('scene-rows').fill('12')
  await gm.getByRole('button', { name: 'Add', exact: true }).click()
  await gm.getByRole('heading', { name: 'Cellar' }).waitFor()
  const scenes = (await api('GET', `/api/campaigns/${campaign.id}`)).scenes as {
    id: string
    name: string
  }[]
  const scene = scenes.find((entry) => entry.name === 'Cellar')!
  const created = await api('POST', `/api/campaigns/${campaign.id}/sessions`, {
    sceneId: scene.id,
    ttlHours: 24,
    maxUses: 10,
  })
  const sessionId = created.session.id as string
  const open = async (page: Page, label: string) => {
    await page.goto(`${base}/s/${sessionId}?debug=1`)
    await page.locator('.table-status .conn-live').waitFor()
    await deps.ready(page, label)
    await page.evaluate(() => (window as unknown as { __vtt: Bridge }).__vtt.fit())
  }
  await open(gm, 'drawing GM')
  let view = await read(gm)
  assert(view.rings.length === 0 && view.walls.length === 0, 'a drawn scene should start empty')

  /* -------------------------------- squares ------------------------------- */

  const stroke = async (points: Pair[]) => {
    const { rev } = await read(gm)
    await drag(gm, points)
    const after = await until(gm, (next) => next.rev > rev && next.previews === 0)
    assert(after, `the stroke ${JSON.stringify(points[0])} never arrived`)
    return after
  }
  await gm.getByTestId('tool-draw').click()
  await gm.getByTestId('draw-panel').waitFor()
  view = await stroke([
    [250, 250],
    [650, 550],
  ])
  assert(
    JSON.stringify(view.rings) === '[[[200,200],[700,200],[700,600],[200,600]]]',
    `the room is not on whole cells: ${JSON.stringify(view.rings)}`,
  )
  assert(segments(view.walls) === 4 && view.painted === 1, 'the room has no closed wall')

  view = await stroke([
    [550, 450],
    [1050, 850],
  ])
  assert(
    view.rings.length === 1 && view.rings[0]!.length === 8 && segments(view.walls) === 8,
    'overlapping rooms should become one outline with no wall inside',
  )
  view = await stroke([
    [1150, 550],
    [1550, 550],
  ])
  assert(view.rings.length === 1, 'a corridor that touches a room should join it')
  await gm.keyboard.down('Shift')
  view = await stroke([
    [350, 350],
    [350, 350],
  ])
  await gm.keyboard.up('Shift')
  assert(view.rings.length === 2, 'Shift should fill a column')

  // Nothing changes: no revision, and the preview goes away.
  const still = view.rev
  await drag(gm, [
    [250, 250],
    [250, 250],
  ])
  await gm.waitForTimeout(250)
  view = await read(gm)
  assert(view.rev === still && view.previews === 0, 'a stroke without effect left something behind')
  console.log('• drew rooms on the grid: overlaps merge, walls follow, Shift makes a column')

  /* -------------------------------- circles ------------------------------- */

  await gm.getByTestId('draw-tool-circle').click()
  await gm.getByTestId('draw-radius').fill('2')
  view = await stroke([[437, 863]])
  const onCurve = view.rings
    .flat()
    .filter(([x, y]) => Math.abs(Math.hypot(x - 437, y - 863) - 200) < 2).length
  assert(
    view.rings.length === 2 && onCurve >= 24,
    `the circle should join the room with a curved edge (${onCurve} nodes)`,
  )
  assert(
    segments(view.walls) === view.rings.flat().length,
    'walls should follow every node of the outline',
  )
  await gm.getByTestId('draw-radius').fill('0.75')
  view = await stroke(
    Array.from({ length: 24 }, (_, i): Pair => [1500 + i * 14, 550 + 180 * Math.sin(i / 5)]),
  )
  assert(
    view.rings.length === 2 && Math.max(...view.rings.flat().map((point) => point[0])) > 1850,
    'a sweep from the corridor should join it',
  )
  const swept = view.rings
  await gm.keyboard.press('ControlOrMeta+z')
  assert(
    await until(gm, (next) => JSON.stringify(next.rings) !== JSON.stringify(swept)),
    'undo did nothing',
  )
  await gm.keyboard.press('ControlOrMeta+Shift+z')
  assert(
    await until(gm, (next) => JSON.stringify(next.rings) === JSON.stringify(swept)),
    'redo did not bring the stroke back exactly',
  )
  console.log('• circle brush: stamped off the grid, swept a tunnel, undone and redone')

  /* -------------------------------- player -------------------------------- */

  const playerContext = await deps.browser.newContext({ viewport: { width: 1024, height: 768 } })
  deps.own(playerContext)
  await deps.prepare(playerContext)
  const player = await playerContext.newPage()
  deps.watch(player, 'drawing-player')
  await player.goto(`${base}/j/${created.invite.code}`)
  await player.getByLabel('Your name at the table').fill('Ara')
  await player.getByRole('button', { name: 'Join the table' }).click()
  await player.locator('.table-screen').waitFor()
  await open(player, 'drawing player')
  assert(
    (await player.getByTestId('tool-draw').count()) === 0,
    'players must not get the draw tool',
  )
  const seen = await read(player)
  assert(
    JSON.stringify(seen.rings) === JSON.stringify((await read(gm)).rings),
    'the player has a different floor',
  )

  const token = await gm.evaluate(() =>
    Object.values((window as unknown as { __vtt: Bridge }).__vtt.state().tokens).find(
      (entry) => entry.ownerMemberId,
    )!,
  )
  const inside = (rings: Pair[][], x: number, y: number) => {
    let odd = false
    for (const ring of rings) {
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const a = ring[i]!
        const b = ring[j]!
        if (a[1] > y !== b[1] > y && x < ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]) + a[0]) {
          odd = !odd
        }
      }
    }
    return odd
  }
  assert(inside(seen.rings, token.x, token.y), 'the new player was seated inside rock')

  const place = async (x: number, y: number) => {
    await send(gm, 'token:update', {
      id: token.id,
      patch: { x, y, light: { enabled: true, radius: 900, color: '#ffe0a3', intensity: 1 } },
    })
    await player.waitForTimeout(350)
  }
  const walk = async (x: number, y: number) => {
    await send(player, 'token:move', { id: token.id, x, y })
    await player.waitForTimeout(350)
    return player.evaluate((id) => {
      const { x: px, y: py } = (window as unknown as { __vtt: Bridge }).__vtt.state().tokens[id]!
      return [px, py] as Pair
    }, token.id)
  }
  await place(250, 350)
  assert(await canSee(player, 250, 560), 'the player should see the room')
  assert(!(await canSee(player, 600, 350)), 'the column should cast a shadow')
  assert(!(await canSee(player, 120, 350)), 'rock should stay dark')
  await place(437, 863)
  let leaks = 0
  for (let k = 0; k < 48; k++) {
    const angle = Math.PI * (0.15 + (k / 48) * 0.7)
    if (await canSee(player, 437 + 209 * Math.cos(angle), 863 + 209 * Math.sin(angle))) leaks += 1
  }
  assert(leaks === 0, `light leaks through the curved wall at ${leaks} points`)
  assert((await walk(437, 1150))[1] === 863, 'a curved wall should stop a token')

  // A new passage opens on the player's screen without a reload.
  await place(250, 350)
  assert((await walk(150, 350))[0] === 250, 'the west wall should stop the token')
  await gm.getByTestId('draw-tool-square').click()
  view = await stroke([
    [150, 350],
    [150, 350],
  ])
  assert(await until(player, (next) => has(next.rings, 100, 300)), 'the player missed the passage')
  assert((await walk(150, 350))[0] === 150, 'the carved passage should be open')
  await gm.getByTestId('draw-mode-fill').click()
  await place(250, 350)
  view = await stroke([
    [150, 350],
    [150, 350],
  ])
  await until(player, (next) => !has(next.rings, 100, 300))
  assert((await walk(150, 350))[0] === 250, 'refilled rock should block again')
  await gm.getByTestId('draw-mode-carve').click()
  console.log(
    '• player: seated on floor, shadows from column and curve, passages open and close live',
  )

  /* --------------------------------- doors -------------------------------- */

  const click = async (x: number, y: number) => {
    const point = await at(gm, x, y)
    await gm.mouse.click(point.x, point.y)
    // Two quick taps would be a double-tap.
    await gm.waitForTimeout(360)
  }
  const addDoor = async (a: Pair, b: Pair) => {
    const known = new Set((await read(gm)).walls.map((wall) => wall.id))
    await click(...a)
    await click(...b)
    await gm.keyboard.press('Enter')
    const after = await until(gm, (next) =>
      next.walls.some((wall) => wall.kind === 'door' && !known.has(wall.id)),
    )
    assert(after, 'the door never arrived')
    return after.walls.find((wall) => wall.kind === 'door' && !known.has(wall.id))!
  }
  const setDoor = async (id: string, isOpen: boolean) => {
    await send(gm, 'door:toggle', { id, open: isOpen })
    await player.waitForTimeout(350)
  }
  await gm.getByTestId('tool-wall').click()
  await gm.getByTestId('wall-kind-door').click()
  const mouth = await addDoor([1106, 505], [1094, 596])
  assert(
    JSON.stringify(mouth.points) === '[[1100,500],[1100,600]]',
    `the corridor door should snap to its corners: ${JSON.stringify(mouth.points)}`,
  )
  const before = segments((await read(gm)).walls)
  const top = await addDoor([308, 206], [392, 195])
  assert(
    JSON.stringify(top.points) === '[[300,200],[400,200]]',
    `the wall door should snap to wall and grid: ${JSON.stringify(top.points)}`,
  )
  assert(segments((await read(gm)).walls) === before + 1, 'the door should open the wall behind it')

  await place(1000, 550)
  assert(!(await canSee(player, 1250, 550)), 'a closed door should block sight')
  assert((await walk(1250, 550))[0] === 1000, 'a closed door should block the way')
  await setDoor(mouth.id, true)
  assert(await canSee(player, 1250, 550), 'an open door should show the corridor')
  assert((await walk(1250, 550))[0] === 1250, 'an open door should let the token through')
  await place(350, 260)
  assert(!(await canSee(player, 350, 150)), 'the closed wall door should block sight')
  await setDoor(top.id, true)
  assert(await canSee(player, 350, 150), 'no wall may remain behind an open door')
  assert((await walk(350, 150))[1] === 150, 'an open wall door should let the token through')
  console.log('• doors snap to the drawing; closed they block, open nothing is left behind them')

  if (deps.screenshots) {
    await place(1000, 550)
    await gm.getByTestId('tool-draw').click()
    await gm.waitForTimeout(250)
    await gm.screenshot({ path: path.join(deps.screenshots, 'drawing-gm.png') })
    await player.screenshot({ path: path.join(deps.screenshots, 'drawing-player.png') })
    console.log('• screenshots written to docs/assets/drawing-*.png')
  }

  /* --------------------------------- touch -------------------------------- */

  const touch = await gmContext.newPage()
  deps.watch(touch, 'drawing-touch')
  await open(touch, 'drawing touch')
  await touch.getByTestId('tool-draw').click()
  const cdp = await gmContext.newCDPSession(touch)
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 2 })
  const fingers = (
    type: 'touchStart' | 'touchMove' | 'touchEnd',
    points: { x: number; y: number }[],
  ) =>
    cdp.send('Input.dispatchTouchEvent', {
      type,
      touchPoints: points.map((point, id) => ({ ...point, id })),
    })
  const a = await at(touch, 1350, 950)
  const b = await at(touch, 1550, 1050)
  let { rev } = await read(touch)
  await fingers('touchStart', [a])
  await fingers('touchMove', [b])
  await fingers('touchEnd', [])
  assert(
    await until(touch, (next) => next.rev > rev && has(next.rings, 1300, 900)),
    'one finger should draw',
  )
  rev = (await read(touch)).rev
  await fingers('touchStart', [a])
  await fingers('touchMove', [{ x: a.x + 120, y: a.y - 80 }])
  await fingers('touchStart', [{ x: a.x + 120, y: a.y - 80 }, b])
  await fingers('touchEnd', [])
  await touch.waitForTimeout(300)
  assert((await read(touch)).rev === rev, 'a second finger should cancel the stroke')
  await touch.close()
  console.log('• touch: one finger draws, a second one cancels the stroke')

  /* -------------------------- campaign page, reload ----------------------- */

  const card = await gmContext.newPage()
  deps.watch(card, 'drawing-card')
  await card.goto(`${base}/campaigns/${campaign.id}`)
  const thumb = card.getByTestId('scene-drawing')
  await thumb.waitFor()
  await card.waitForTimeout(400)
  const loaded = await thumb.evaluate((node) => (node as HTMLImageElement).naturalWidth)
  assert(loaded > 0, 'the scene card should show the drawn map')
  await card.close()

  const kept = await readDrawnMap(gm)
  await open(gm, 'drawing GM again')
  assert(
    JSON.stringify(await readDrawnMap(gm)) === JSON.stringify(kept),
    'a reload changed the map',
  )
  assert((await read(gm)).problem === null, 'something was refused along the way')
  console.log('• the scene card pictures the map, and a reload keeps floor, walls and doors')

  if (deps.perf) await measure(deps, gm, player)

  const left = await readDrawnMap(gm)
  await gm.close()
  await playerContext.close()
  return { sessionId, ...left }
}

/** A dense cave: frame cost, shadow cost of a door, and how fast strokes travel. */
async function measure(deps: DrawingDeps, gm: Page, player: Page): Promise<void> {
  const assert: DrawingDeps['assert'] = deps.assert
  // Strokes and lights share a budget of 120 intents per 10 s.
  await gm.waitForTimeout(10_500)
  let seed = 7
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed / 2 ** 32
  }
  const gmBefore = await read(gm)
  // The scale doc 07 plans for: 80 × 60 cells. Extending the canvas adds rock.
  await send(gm, 'scene:update', { patch: { width: 8000, height: 6000 } })
  // Start from rock: criss-crossing passages that leave hundreds of small rocks.
  await send(gm, 'map:clear', {})
  await send(gm, 'map:draw', {
    requestId: 'dense',
    mode: 'carve',
    shape: {
      type: 'brush',
      points: Array.from({ length: 220 }, (): Pair => [random() * 8000, random() * 6000]),
      radius: 20,
    },
  })
  const dense = await until(gm, (next) => next.rev >= gmBefore.rev + 3, 10_000)
  assert(dense, `the dense map never arrived (${(await read(gm)).problem ?? 'no error'})`)
  const points = dense.rings.flat().length
  assert(points >= 4000, `the dense map is not dense: ${points} points`)

  for (let n = 0; n < 12; n++) {
    await send(gm, 'light:save', {
      light: {
        x: 2500 + (n % 4) * 1000,
        y: 2000 + Math.floor(n / 4) * 1000,
        radius: 900,
        color: '#ffb35c',
        intensity: 1,
        enabled: true,
      },
    })
  }
  await player.waitForFunction(
    () => (window as unknown as { __vtt: Bridge }).__vtt.lighting().lights >= 12,
    undefined,
    { timeout: 10_000, polling: 50 },
  )
  const frame = await player.evaluate(() =>
    (window as unknown as { __vtt: Bridge }).__vtt.bench(60),
  )
  // A door next to the lights: what one toggle costs in shadow geometry.
  const doorId = 'wal_0000000000000000d00e'
  const doorWall = {
    id: doorId,
    points: [
      [2990, 2990],
      [3010, 3010],
    ],
    kind: 'door',
    open: false,
    blocksLight: true,
    blocksMove: true,
    secret: false,
  }
  await send(gm, 'wall:save', { wall: doorWall })
  await player.waitForTimeout(500)
  const relitBefore = await player.evaluate(
    () => (window as unknown as { __vtt: Bridge }).__vtt.lighting().recomputes,
  )
  await send(gm, 'door:toggle', { id: doorId, open: true })
  await player.waitForTimeout(500)
  const lighting = await player.evaluate(() =>
    (window as unknown as { __vtt: Bridge }).__vtt.lighting(),
  )

  // Both pages share a clock, so the player can time the GM's strokes.
  const times: number[] = []
  for (let n = 0; n < 8; n++) {
    const rev = (await read(player)).rev
    const arrived = player.evaluate(
      (known) =>
        new Promise<number>((resolve) => {
          const vtt = (window as unknown as { __vtt: Bridge }).__vtt
          const poll = () => (vtt.state().rev > known ? resolve(Date.now()) : setTimeout(poll, 1))
          poll()
        }),
      rev,
    )
    const sent = await gm.evaluate((step) => {
      const at = Date.now()
      ;(window as unknown as { __vtt: Bridge }).__vtt.send('map:draw', {
        requestId: `timed-${step}`,
        mode: step % 2 ? 'fill' : 'carve',
        shape: { type: 'rect', x: 900, y: 500, w: 100, h: 100 },
      })
      return at
    }, n)
    times.push((await arrived) - sent)
  }
  times.sort((p, q) => p - q)
  console.log(
    `• dense drawn map: ${points} outline points, 12 lights at ${frame.ms} ms/frame; ` +
      `a door recomputed ${lighting.recomputes - relitBefore} light(s) in ` +
      `${lighting.lastComputeMs} ms; strokes reach the player in ${times[4]} ms ` +
      `(slowest ${times[7]} ms)`,
  )
  assert(frame.ms <= 16.7, `the renderer took ${frame.ms} ms per frame on a dense drawn map`)
  assert(
    lighting.lastComputeMs <= 16.7,
    `a door took ${lighting.lastComputeMs} ms of shadow geometry on a dense drawn map`,
  )
  assert(times[7]! <= 150, `a stroke took ${times[7]} ms to reach the player`)
}
