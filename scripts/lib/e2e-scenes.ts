import path from 'node:path'
import type { Page } from 'playwright-core'
import type { DrawingDeps } from './e2e-drawing'

/**
 * The scene switching section of the E2E run: the GM takes a player to another
 * map from the table's panel, and back from the campaign page.
 */

type Bridge = {
  state(): {
    status: string
    scene: { id: string } | null
    tokens: Record<string, { id: string; sceneId: string; ownerMemberId: string | null }>
  }
  perf(): { textures: number }
  tool(tool: string): void
}
const view = (page: Page) =>
  page.evaluate(() => {
    const vtt = (window as unknown as { __vtt: Bridge }).__vtt
    const { scene, tokens, status } = vtt.state()
    return {
      scene: scene?.id,
      status,
      textures: vtt.perf().textures,
      own: Object.values(tokens).filter((token) => token.ownerMemberId),
    }
  })

export async function runScenes(deps: DrawingDeps): Promise<void> {
  const { base, gmContext } = deps
  const assert: DrawingDeps['assert'] = deps.assert
  const api = async (method: string, url: string, data?: object) => {
    const response = await gmContext.request.fetch(`${base}${url}`, { method, data })
    assert(response.ok(), `${method} ${url} answered ${response.status()}`)
    return response.json()
  }
  const { campaign } = await api('POST', '/api/campaigns', { name: 'Two Maps', description: '' })
  const scenes = `/api/campaigns/${campaign.id}/scenes`
  const village = (await api('POST', scenes, { name: 'Village' })).scene
  const cellar = (
    await api('POST', scenes, { name: 'Cellar', mapKind: 'drawn', cols: 20, rows: 12 })
  ).scene
  const created = await api('POST', `/api/campaigns/${campaign.id}/sessions`, {
    sceneId: village.id,
    ttlHours: 24,
    maxUses: 10,
  })
  const open = async (page: Page, label: string) => {
    await page.goto(`${base}/s/${created.session.id}?debug=1`)
    await page.locator('.table-status .conn-live').waitFor()
    await deps.ready(page, label)
  }
  const gm = await gmContext.newPage()
  deps.watch(gm, 'scenes-gm')
  await open(gm, 'scenes GM')
  const playerContext = await deps.browser.newContext({ viewport: { width: 1024, height: 768 } })
  deps.own(playerContext)
  await deps.prepare(playerContext)
  const player = await playerContext.newPage()
  deps.watch(player, 'scenes-player')
  await player.goto(`${base}/j/${created.invite.code}`)
  await player.getByLabel('Your name at the table').fill('Ara')
  await player.getByRole('button', { name: 'Join the table' }).click()
  await player.locator('.table-screen').waitFor()
  await open(player, 'scenes player')
  assert((await player.getByTestId('scenes-panel').count()) === 0, 'players must not pick scenes')

  const arrives = async (sceneId: string) => {
    for (const page of [gm, player]) {
      const deadline = Date.now() + 5000
      while ((await view(page)).scene !== sceneId) {
        assert(Date.now() < deadline, 'not everyone reached the new scene')
        await page.waitForTimeout(30)
      }
      const { status, own } = await view(page)
      assert(status === 'live', `the table is ${status} after a switch`)
      assert(
        own.length === 1 && own[0]!.sceneId === sceneId,
        'the player should have one token here',
      )
    }
    return (await view(player)).own[0]!.id
  }
  const atVillage = await arrives(village.id)
  // Mid-measure and with a tool open: neither may survive the move.
  await gm.getByTestId('tool-fog').click()
  const show = gm.getByTestId(`scene-show-${cellar.id}`)
  await show.click()
  await show.click()
  const atCellar = await arrives(cellar.id)
  assert(atCellar !== atVillage, 'each scene should have its own token')
  await gm.locator('.strip-center strong', { hasText: 'Cellar' }).waitFor()
  await player.locator('.strip-center strong', { hasText: 'Cellar' }).waitFor()
  // Only drawn scenes have the drawing tool: the table follows the new kind.
  await gm.getByTestId('tool-draw').waitFor()
  if (deps.screenshots) {
    await gm.getByTestId('scenes-panel').scrollIntoViewIfNeeded()
    await gm.screenshot({ path: path.join(deps.screenshots, 'scenes-gm.png') })
  }
  await open(player, 'scenes player again')
  assert((await arrives(cellar.id)) === atCellar, 'a reload changed the token')

  await gm.getByTestId('tool-draw').click()
  const dash = await gmContext.newPage()
  deps.watch(dash, 'scenes-campaign')
  await dash.goto(`${base}/campaigns/${campaign.id}`)
  await dash.getByTestId('live-scene').selectOption(village.id)
  assert((await arrives(village.id)) === atVillage, 'the first token should be waiting')
  assert((await gm.getByTestId('tool-draw').count()) === 0, 'the drawing tool stayed behind')
  if (deps.screenshots) {
    await dash.screenshot({ path: path.join(deps.screenshots, 'scenes-campaign.png') })
  }
  await dash.close()
  console.log('• scenes: switched live from the table and the campaign page, tokens kept apart')
}
