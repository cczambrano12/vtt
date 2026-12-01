import path from 'node:path'
import type { Page } from 'playwright-core'
import type { DrawingDeps } from './e2e-drawing'

/**
 * The darkness eraser section of the E2E run: the GM erases and repaints the
 * darkness of a hex scene with the real tool while a player watches.
 */

type Pair = [number, number]
type Bridge = {
  state(): {
    fog: { rings: Pair[][] } | null
    scene: { revealedHexes: Pair[] } | null
    problem: string | null
  }
  drawing(): { ghosts: { state: string }[] }
  worldClient(x: number, y: number): { x: number; y: number }
  canSee(x: number, y: number): boolean
  preview(on: boolean): void
  fit(): void
}
const rings = (page: Page) =>
  page.evaluate(() => (window as unknown as { __vtt: Bridge }).__vtt.state().fog?.rings ?? [])
const canSee = (page: Page, x: number, y: number) =>
  page.evaluate(
    ([wx, wy]) => (window as unknown as { __vtt: Bridge }).__vtt.canSee(wx!, wy!),
    [x, y],
  )
const at = (page: Page, x: number, y: number) =>
  page.evaluate(
    ([wx, wy]) => (window as unknown as { __vtt: Bridge }).__vtt.worldClient(wx!, wy!),
    [x, y],
  )

export async function runFog(deps: DrawingDeps): Promise<void> {
  const { base, gmContext } = deps
  const assert: DrawingDeps['assert'] = deps.assert
  const api = async (method: string, url: string, data?: object) => {
    const response = await gmContext.request.fetch(`${base}${url}`, { method, data })
    assert(response.ok(), `${method} ${url} answered ${response.status()}`)
    return response.json()
  }
  const { campaign } = await api('POST', '/api/campaigns', { name: 'Dim Deeps', description: '' })
  const { scene } = await api('POST', `/api/campaigns/${campaign.id}/scenes`, { name: 'Wilds' })
  await api('PATCH', `/api/scenes/${scene.id}`, { gridType: 'hex' })
  const created = await api('POST', `/api/campaigns/${campaign.id}/sessions`, {
    sceneId: scene.id,
    ttlHours: 24,
    maxUses: 10,
  })
  const open = async (page: Page, label: string) => {
    await page.goto(`${base}/s/${created.session.id}?debug=1`)
    await page.locator('.table-status .conn-live').waitFor()
    await deps.ready(page, label)
    await page.evaluate(() => (window as unknown as { __vtt: Bridge }).__vtt.fit())
  }
  const gm = await gmContext.newPage()
  deps.watch(gm, 'fog-gm')
  await open(gm, 'fog GM')
  const playerContext = await deps.browser.newContext({ viewport: { width: 1024, height: 768 } })
  deps.own(playerContext)
  await deps.prepare(playerContext)
  const player = await playerContext.newPage()
  deps.watch(player, 'fog-player')
  await player.goto(`${base}/j/${created.invite.code}`)
  await player.getByLabel('Your name at the table').fill('Ara')
  await player.getByRole('button', { name: 'Join the table' }).click()
  await player.locator('.table-screen').waitFor()
  await open(player, 'fog player')
  assert((await player.getByTestId('tool-fog').count()) === 0, 'players must not get the eraser')

  const settles = async (label: string, test: () => Promise<boolean>) => {
    const deadline = Date.now() + 5000
    while (!(await test())) {
      assert(Date.now() < deadline, label)
      await gm.waitForTimeout(30)
    }
  }
  const drag = async (points: Pair[]) => {
    const before = JSON.stringify(await rings(gm))
    for (const [index, point] of points.entries()) {
      const { x, y } = await at(gm, ...point)
      await gm.mouse.move(x, y)
      if (index === 0) await gm.mouse.down()
    }
    await gm.mouse.up()
    await settles('the stroke never arrived', async () => {
      return JSON.stringify(await rings(gm)) !== before
    })
    const after = JSON.stringify(await rings(gm))
    await settles(
      'the player has a different fog',
      async () => JSON.stringify(await rings(player)) === after,
    )
  }

  await gm.locator('.vtt-stage canvas').hover()
  await gm.keyboard.press('e')
  await gm.getByTestId('fog-panel').waitFor()
  assert(!(await canSee(player, 800, 600)), 'the map should start dark')
  await gm.getByTestId('fog-radius').fill('2')
  // A ring: what it encloses stays dark.
  await drag(
    Array.from({ length: 33 }, (_, i): Pair => {
      const angle = (i / 32) * Math.PI * 2
      return [1000 + 600 * Math.cos(angle), 900 + 600 * Math.sin(angle)]
    }),
  )
  assert(await canSee(player, 1600, 900), 'the erased area should be lit')
  assert(!(await canSee(player, 1000, 900)), 'the hole should stay dark')
  if (deps.screenshots) {
    await gm.screenshot({ path: path.join(deps.screenshots, 'fog-eraser-gm.png') })
    await player.screenshot({ path: path.join(deps.screenshots, 'fog-eraser-player.png') })
  }

  await gm.keyboard.down('Shift')
  await drag([[1600, 900]])
  await gm.keyboard.up('Shift')
  assert(!(await canSee(player, 1600, 900)), 'Shift should paint the darkness back')
  await gm.getByTestId('fog-mode-fill').click()
  await drag([[400, 900]])
  assert(!(await canSee(player, 400, 900)), 'Paint back should restore the darkness')
  if (deps.screenshots) {
    await player.screenshot({ path: path.join(deps.screenshots, 'fog-painted-player.png') })
  }
  await gm.keyboard.press('ControlOrMeta+z')
  await settles('undo did nothing', () => canSee(player, 400, 900))

  const kept = JSON.stringify(await rings(gm))
  await open(player, 'fog player again')
  assert(JSON.stringify(await rings(player)) === kept, 'the fog changed across a reload')
  await gm.keyboard.press('Escape')
  console.log('• darkness eraser: erased a ring, painted it back, undone, kept after a reload')
}
