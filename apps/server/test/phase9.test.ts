import type {
  ChatMessage,
  Patch,
  RollResult,
  Scene,
  SessionState,
  Snapshot,
  Token,
  TokenCreate,
} from '@vtt/shared'
import { hexCenter } from '@vtt/shared'
import type { FastifyInstance } from 'fastify'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import {
  createTestApp,
  listen,
  multipart,
  noEvent,
  once,
  openSocket,
  samplePng,
  sessionCookie,
  waitConnected,
  type ClientSocket,
  type TestContext,
} from './helpers'

const PASSWORD = 'phase nine test password'

const tokenInput = (overrides: Partial<TokenCreate>): TokenCreate => ({
  name: 'Token',
  kind: 'monster',
  assetId: null,
  x: 500,
  y: 500,
  w: 90,
  h: 90,
  rotation: 0,
  z: 0,
  locked: false,
  ownerMemberId: null,
  stats: {},
  conditions: [],
  light: null,
  ...overrides,
})

/** Waits for the next patch that satisfies `match`. */
function sceneOf(patch: Patch): Scene {
  const op = patch.ops.find((entry) => entry.coll === 'scene')
  if (op?.op !== 'put') throw new Error('No scene in patch')
  return op.data as Scene
}

function patchWhere(socket: ClientSocket, match: (patch: Patch) => boolean, timeoutMs = 3000) {
  return new Promise<Patch>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('no matching patch')), timeoutMs)
    const listener = (patch: Patch) => {
      if (!match(patch)) return
      clearTimeout(timer)
      socket.off('patch', listener as never)
      resolve(patch)
    }
    socket.on('patch', listener as never)
  })
}

const stateOf = (patch: Patch): SessionState | null => {
  const op = patch.ops.find((entry) => entry.coll === 'session')
  return op && op.op === 'put' ? (op.data as SessionState) : null
}

describe('Phase 9: server-side fog, combat, chat, handouts, recap', () => {
  let ctx: TestContext
  let app: FastifyInstance
  let url = ''
  let cookie = ''
  let campaignId = ''
  let sceneId = ''
  let sessionId = ''
  const tokens: string[] = []
  const memberIds: string[] = []
  const sockets: ClientSocket[] = []

  const open = async (auth: { cookie?: string; token?: string }) => {
    const socket = openSocket(url, { ...auth, sessionId })
    sockets.push(socket)
    const snapshot = once<Snapshot>(socket, 'snapshot')
    await waitConnected(socket)
    return { socket, snapshot: await snapshot }
  }

  const add = async (gm: ClientSocket, overrides: Partial<TokenCreate>) => {
    const patch = patchWhere(gm, (p) => p.ops.some((op) => op.coll === 'tokens' && op.op === 'put'))
    gm.emit('token:add', { token: tokenInput(overrides) })
    return ((await patch).ops[0] as { data: Token }).data
  }

  beforeAll(async () => {
    ctx = await createTestApp()
    app = ctx.app
    url = await listen(app)
    const setup = await app.inject({
      method: 'POST',
      url: '/api/auth/setup',
      payload: { name: 'Keeper', password: PASSWORD },
    })
    cookie = sessionCookie(setup)
    const campaign = await app.inject({
      method: 'POST',
      url: '/api/campaigns',
      headers: { cookie },
      payload: { name: 'Fog Keep', description: '' },
    })
    campaignId = campaign.json().campaign.id
    sceneId = campaign.json().scenes[0].id
    const created = await app.inject({
      method: 'POST',
      url: `/api/campaigns/${campaignId}/sessions`,
      headers: { cookie },
      payload: { sceneId, ttlHours: 24, maxUses: 10 },
    })
    sessionId = created.json().session.id
    for (const name of ['Ara', 'Bram']) {
      const joined = await app.inject({
        method: 'POST',
        url: `/api/join/${created.json().invite.code}`,
        payload: { displayName: name, guestKey: `guest-phase9-${name.toLowerCase()}` },
      })
      tokens.push(joined.json().memberToken)
      memberIds.push(joined.json().member.id)
    }
  })

  afterEach(async () => {
    for (const socket of sockets.splice(0)) socket.disconnect()
    await new Promise((resolve) => setTimeout(resolve, 60))
  })

  afterAll(async () => {
    await ctx.cleanup()
  })

  describe('server-side fog', () => {
    it('does not send a player a monster in the dark, then reveals it when a torch reaches it', async () => {
      const gm = await open({ cookie })
      const ara = await open({ token: tokens[0] })
      expect(gm.snapshot.scene.ambientLight).toBe(0)

      const hero = await add(gm.socket, {
        name: 'Ara',
        kind: 'pc',
        x: 300,
        y: 300,
        ownerMemberId: memberIds[0]!,
      })
      const goblin = await add(gm.socket, { name: 'Goblin', x: 900, y: 300 })

      // Ara sees her own tokens (the one she got on joining, and the hero),
      // not the goblin: neither in patches nor on resync.
      const resync = once<Snapshot>(ara.socket, 'snapshot')
      ara.socket.emit('session:join', { code: sessionId })
      const snapshot = await resync
      expect(snapshot.tokens.map((token) => token.id)).toContain(hero.id)
      expect(snapshot.tokens.every((token) => token.ownerMemberId === memberIds[0])).toBe(true)

      // She lights a torch (30 ft = 600 px): the goblin is 600 px away, just
      // outside 90 % of the radius; a lantern of 900 px reaches it.
      const revealed = patchWhere(ara.socket, (p) =>
        p.ops.some((op) => op.coll === 'tokens' && op.id === goblin.id && op.op === 'put'),
      )
      ara.socket.emit('token:update', {
        id: hero.id,
        patch: { light: { enabled: true, radius: 900, color: '#ffb35c', intensity: 1 } },
      })
      await revealed

      // Light out: the goblin leaves her view as a delete, in the same revision as the change.
      const hidden = patchWhere(ara.socket, (p) =>
        p.ops.some((op) => op.coll === 'tokens' && op.id === goblin.id && op.op === 'del'),
      )
      ara.socket.emit('token:update', { id: hero.id, patch: { light: null } })
      const patch = await hidden
      expect(patch.ops.some((op) => op.coll === 'tokens' && op.id === hero.id)).toBe(true)
    })

    it('reveals what a wall hid when the GM deletes the wall', async () => {
      const gm = await open({ cookie })
      const ara = await open({ token: tokens[0] })
      const wallId = 'wal_00000000000000000f09'
      const walled = patchWhere(gm.socket, (p) =>
        p.ops.some((op) => op.coll === 'walls' && op.op === 'put'),
      )
      gm.socket.emit('wall:save', {
        wall: {
          id: wallId,
          points: [
            [1800, 0],
            [1800, 2000],
          ],
          kind: 'wall',
          open: false,
          blocksLight: true,
          blocksMove: true,
          secret: false,
        },
      })
      await walled
      const hero = await add(gm.socket, {
        name: 'Ara by the wall',
        kind: 'pc',
        x: 1600,
        y: 1700,
        ownerMemberId: memberIds[0]!,
        light: { enabled: true, radius: 600, color: '#ffb35c', intensity: 1 },
      })
      const ghoul = await add(gm.socket, { name: 'Ghoul', x: 2000, y: 1700 })
      const before = once<Snapshot>(ara.socket, 'snapshot')
      ara.socket.emit('session:join', { code: sessionId })
      expect((await before).tokens.map((token) => token.id)).not.toContain(ghoul.id)

      // The deletion alone must bring the ghoul into view, in the same revision.
      const revealed = patchWhere(ara.socket, (p) =>
        p.ops.some((op) => op.coll === 'tokens' && op.id === ghoul.id && op.op === 'put'),
      )
      gm.socket.emit('wall:remove', { id: wallId })
      const patch = await revealed
      expect(patch.ops.some((op) => op.coll === 'walls' && op.op === 'del')).toBe(true)

      for (const id of [hero.id, ghoul.id]) {
        const gone = patchWhere(gm.socket, (p) => p.ops.some((op) => op.id === id))
        gm.socket.emit('token:remove', { id })
        await gone
      }
    })

    it('keeps every client on the same revision even when a patch is invisible to them', async () => {
      const gm = await open({ cookie })
      const ara = await open({ token: tokens[0] })
      const goblin = await add(gm.socket, { name: 'Lurker', x: 2500, y: 1500 })
      const araRevs: Patch[] = []
      ara.socket.on('patch', (patch: Patch) => araRevs.push(patch))
      const seenByGm = once<Patch>(gm.socket, 'patch')
      gm.socket.emit('token:move', { id: goblin.id, x: 2600, y: 1500 })
      const theirs = await seenByGm
      await new Promise((resolve) => setTimeout(resolve, 150))
      // Ara got the same revision number, with nothing in it she may see.
      const mine = araRevs.find((patch) => patch.rev === theirs.rev)
      expect(mine).toBeDefined()
      expect(mine!.ops).toEqual([])
      expect(theirs.ops).toHaveLength(1)
    })

    it('relays drag previews only to those who can see the token', async () => {
      const gm = await open({ cookie })
      const ara = await open({ token: tokens[0] })
      const hidden = await add(gm.socket, { name: 'Shade', x: 2800, y: 1800 })
      const quiet = noEvent(ara.socket, 'drag:preview', 250)
      gm.socket.emit('drag:preview', { id: hidden.id, x: 2700, y: 1800 })
      await quiet
    })

    it('shows a player what stands in a hex the GM revealed, and hides it again', async () => {
      const gm = await open({ cookie })
      const ara = await open({ token: tokens[0] })
      const toHex = patchWhere(gm.socket, (p) => p.ops.some((op) => op.coll === 'scene'))
      gm.socket.emit('scene:update', { patch: { gridType: 'hex' } })
      const scene = sceneOf(await toHex)
      const grid = {
        type: scene.gridType,
        size: scene.gridSize,
        offsetX: scene.offsetX,
        offsetY: scene.offsetY,
      }
      const center = hexCenter(12, 8, grid)
      const ghoul = await add(gm.socket, { name: 'Ghoul', x: center.x, y: center.y })

      const revealed = patchWhere(ara.socket, (p) =>
        p.ops.some((op) => op.coll === 'tokens' && op.id === ghoul.id && op.op === 'put'),
      )
      gm.socket.emit('fog:hex', { col: 12, row: 8, revealed: true })
      const patch = await revealed
      expect(sceneOf(patch).revealedHexes).toEqual([[12, 8]])

      const hidden = patchWhere(ara.socket, (p) =>
        p.ops.some((op) => op.coll === 'tokens' && op.id === ghoul.id && op.op === 'del'),
      )
      gm.socket.emit('fog:hex', { col: 12, row: 8, revealed: false })
      await hidden

      // Players cannot reveal cells.
      const refused = once<{ code: string }>(ara.socket, 'error')
      ara.socket.emit('fog:hex', { col: 1, row: 1, revealed: true })
      expect((await refused).code).toBe('forbidden')

      // Recalibrating the grid forgets revealed cells.
      const again = patchWhere(gm.socket, (p) => p.ops.some((op) => op.coll === 'scene'))
      gm.socket.emit('fog:hex', { col: 2, row: 2, revealed: true })
      await again
      const square = patchWhere(gm.socket, (p) => p.ops.some((op) => op.coll === 'scene'))
      gm.socket.emit('scene:update', { patch: { gridType: 'square' } })
      expect(sceneOf(await square).revealedHexes).toEqual([])
    })

    it('turns hexes flat-top, keeps it through other edits, and forgets revealed cells', async () => {
      const gm = await open({ cookie })
      const scenePatch = () => patchWhere(gm.socket, (p) => p.ops.some((op) => op.coll === 'scene'))

      let next = scenePatch()
      gm.socket.emit('scene:update', { patch: { gridType: 'hex' } })
      expect(sceneOf(await next).hexOrientation).toBe('pointy')
      next = scenePatch()
      gm.socket.emit('fog:hex', { col: 3, row: 3, revealed: true })
      expect(sceneOf(await next).revealedHexes).toEqual([[3, 3]])

      next = scenePatch()
      gm.socket.emit('scene:update', { patch: { hexOrientation: 'flat' } })
      const flat = sceneOf(await next)
      expect(flat.hexOrientation).toBe('flat')
      expect(flat.revealedHexes).toEqual([])

      // A patch that leaves the orientation out must not reset it.
      next = scenePatch()
      gm.socket.emit('scene:update', { patch: { ambientLight: 0 } })
      expect(sceneOf(await next).hexOrientation).toBe('flat')

      // Back to the square grid for the rest of the suite.
      next = scenePatch()
      gm.socket.emit('scene:update', { patch: { gridType: 'square', hexOrientation: 'pointy' } })
      await next
    })

    it('sends everything once the scene is lit', async () => {
      const gm = await open({ cookie })
      const ara = await open({ token: tokens[0] })
      const count = gm.snapshot.tokens.length
      const lit = patchWhere(ara.socket, (p) => p.ops.some((op) => op.coll === 'scene'))
      gm.socket.emit('scene:update', { patch: { ambientLight: 1 } })
      const patch = await lit
      const visible = new Set([
        ...ara.snapshot.tokens.map((token) => token.id),
        ...patch.ops.filter((op) => op.coll === 'tokens').map((op) => op.id),
      ])
      expect(visible.size).toBe(count)
      // Back to dark for the rest of the suite.
      // (the GM may still have the "lit" patch in flight, so match the value).
      const dark = patchWhere(gm.socket, (p) =>
        p.ops.some((op) => op.coll === 'scene' && sceneOf(p).ambientLight === 0),
      )
      gm.socket.emit('scene:update', { patch: { ambientLight: 0 } })
      await dark
    })
  })

  describe('combat', () => {
    it('orders turns, lets players roll for their own token and the GM roll for the foes', async () => {
      const gm = await open({ cookie })
      const ara = await open({ token: tokens[0] })
      const bram = await open({ token: tokens[1] })
      const snapshot = gm.snapshot
      const hero = snapshot.tokens.find((token) => token.ownerMemberId === memberIds[0])!
      const bramToken = await add(gm.socket, {
        name: 'Bram',
        kind: 'pc',
        x: 320,
        y: 320,
        ownerMemberId: memberIds[1]!,
      })
      const goblin = snapshot.tokens.find((token) => token.name === 'Goblin')!

      const started = patchWhere(
        gm.socket,
        (p) => stateOf(p)?.combat !== null && stateOf(p) !== null,
      )
      gm.socket.emit('combat:start', { tokenIds: [hero.id, bramToken.id, goblin.id] })
      const combat = stateOf(await started)!.combat!
      expect(combat.round).toBe(1)
      expect(combat.entries.map((entry) => entry.side).sort()).toEqual(['foes', 'party', 'party'])

      // Bram may not roll for Ara.
      const araEntry = combat.entries.find((entry) => entry.tokenId === hero.id)!
      const refused = once<{ code: string }>(bram.socket, 'error')
      bram.socket.emit('combat:roll', { entryId: araEntry.id, modifier: 0 })
      expect((await refused).code).toBe('forbidden')

      // Ara rolls with +2 DEX; everyone sees the dice.
      const araRoll = once<{ roll: RollResult }>(gm.socket, 'roll:result')
      const afterAra = patchWhere(gm.socket, (p) =>
        Boolean(
          stateOf(p)?.combat?.entries.some(
            (entry) => entry.id === araEntry.id && entry.initiative !== null,
          ),
        ),
      )
      ara.socket.emit('combat:roll', { entryId: araEntry.id, modifier: 2 })
      const roll = (await araRoll).roll
      expect(roll.formula).toBe('1d20+2')
      expect(roll.label).toBe('Initiative: Ara')
      const ordered = stateOf(await afterAra)!.combat!
      expect(ordered.entries.find((entry) => entry.id === araEntry.id)!.initiative).toBe(roll.total)
      expect(ordered.entries[0]!.initiative).toBe(roll.total)

      // The GM rolls once for the whole foe side.
      const foeRoll = patchWhere(gm.socket, (p) =>
        Boolean(
          stateOf(p)?.combat?.entries.every(
            (entry) => entry.side !== 'foes' || entry.initiative !== null,
          ),
        ),
      )
      gm.socket.emit('combat:roll', { side: 'foes', modifier: 0 })
      const withFoes = stateOf(await foeRoll)!.combat!

      // Players do not learn the names of foes they cannot see.
      const araView = once<Snapshot>(ara.socket, 'snapshot')
      ara.socket.emit('session:join', { code: sessionId })
      const araCombat = (await araView).state.combat!
      const foe = araCombat.entries.find((entry) => entry.side === 'foes')!
      expect(foe.name).toBe('Unseen foe')
      expect(foe.tokenId).toBeNull()

      // Only the owner of the current turn (or the GM) can pass it on.
      const current = withFoes.entries[withFoes.turn]!
      const owner = current.tokenId === hero.id ? ara : current.tokenId === bramToken.id ? bram : gm
      const other = owner === ara ? bram : ara
      const notYours = once<{ code: string }>(other.socket, 'error')
      other.socket.emit('combat:next', {})
      expect((await notYours).code).toBe('forbidden')
      const advanced = patchWhere(gm.socket, (p) => stateOf(p)?.combat?.turn === withFoes.turn + 1)
      owner.socket.emit('combat:next', {})
      await advanced

      // Wrapping past the last entry starts round 2.
      const toEnd = withFoes.entries.length - 1 - (withFoes.turn + 1)
      for (let index = 0; index < toEnd; index++) {
        const step = once<Patch>(gm.socket, 'patch')
        gm.socket.emit('combat:next', {})
        await step
      }
      const wrapped = patchWhere(gm.socket, (p) => stateOf(p)?.combat?.round === 2)
      gm.socket.emit('combat:next', {})
      expect(stateOf(await wrapped)!.combat!.turn).toBe(0)

      const ended = patchWhere(gm.socket, (p) => stateOf(p) !== null && stateOf(p)!.combat === null)
      gm.socket.emit('combat:end', {})
      await ended
    })

    it('puts a player-owned token with the party, whatever its kind', async () => {
      const gm = await open({ cookie })
      const pet = await add(gm.socket, {
        name: 'Hound',
        kind: 'npc',
        x: 340,
        y: 340,
        ownerMemberId: memberIds[0]!,
      })
      const started = patchWhere(gm.socket, (p) => Boolean(stateOf(p)?.combat))
      gm.socket.emit('combat:start', { tokenIds: [pet.id] })
      expect(stateOf(await started)!.combat!.entries[0]!.side).toBe('party')
      const ended = patchWhere(gm.socket, (p) => stateOf(p) !== null && stateOf(p)!.combat === null)
      gm.socket.emit('combat:end', {})
      await ended
    })

    it('refuses combat controls to players', async () => {
      const ara = await open({ token: tokens[0] })
      const refused = once<{ code: string }>(ara.socket, 'error')
      ara.socket.emit('combat:start', { tokenIds: [] })
      expect((await refused).code).toBe('forbidden')
    })
  })

  describe('chat, handouts and recap', () => {
    it('delivers whispers to the GM only', async () => {
      const gm = await open({ cookie })
      const ara = await open({ token: tokens[0] })
      const bram = await open({ token: tokens[1] })

      const gmHeard = once<{ message: ChatMessage }>(gm.socket, 'chat:message')
      const everyone = once<{ message: ChatMessage }>(bram.socket, 'chat:message')
      ara.socket.emit('chat:send', { body: '  I check the door for traps.  ', whisper: false })
      expect((await everyone).message.body).toBe('I check the door for traps.')
      await gmHeard

      const toGm = once<{ message: ChatMessage }>(gm.socket, 'chat:message')
      const bramQuiet = noEvent(bram.socket, 'chat:message', 250)
      ara.socket.emit('chat:send', { body: 'I pocket the ruby.', whisper: true })
      expect((await toGm).message.whisper).toBe(true)
      await bramQuiet

      const history = once<Snapshot>(bram.socket, 'snapshot')
      bram.socket.emit('session:join', { code: sessionId })
      const bodies = (await history).recentChat.map((message) => message.body)
      expect(bodies).toContain('I check the door for traps.')
      expect(bodies).not.toContain('I pocket the ruby.')
    })

    it('shows a handout to everyone and hides it again', async () => {
      const form = multipart('letter.png', 'image/png', await samplePng(64, 48))
      const upload = await app.inject({
        method: 'POST',
        url: `/api/campaigns/${campaignId}/assets?kind=handout`,
        headers: { cookie, 'content-type': form.contentType },
        payload: form.body,
      })
      expect(upload.statusCode).toBe(201)
      const assetId = upload.json().asset.id

      const gm = await open({ cookie })
      const ara = await open({ token: tokens[0] })
      const shown = patchWhere(ara.socket, (p) => Boolean(stateOf(p)?.handout))
      gm.socket.emit('handout:show', { assetId, title: '' })
      const handout = stateOf(await shown)!.handout!
      expect(handout.assetId).toBe(assetId)
      expect(handout.title).toBe('letter')

      // The player can fetch it with their seat token.
      const file = await app.inject({
        method: 'GET',
        url: `/api/assets/${assetId}/file`,
        headers: { 'x-member-token': tokens[0]! },
      })
      expect(file.statusCode).toBe(200)

      const hidden = patchWhere(
        ara.socket,
        (p) => stateOf(p) !== null && stateOf(p)!.handout === null,
      )
      gm.socket.emit('handout:hide', {})
      await hidden
    })

    it('writes a Markdown recap of rolls and chat for the GM', async () => {
      const recap = await app.inject({
        method: 'GET',
        url: `/api/sessions/${sessionId}/recap`,
        headers: { cookie },
      })
      expect(recap.statusCode).toBe(200)
      expect(recap.headers['content-type']).toMatch(/text\/markdown/)
      const text = recap.body
      expect(text).toMatch(/^# Fog Keep — Scene 1/)
      expect(text).toContain('**At the table:**')
      expect(text).toMatch(/🎲 \*\*Ara\*\* Initiative: Ara: 1d20\+2 → \[\d+\] \+ 2 = \*\*\d+\*\*/)
      expect(text).toContain('**Ara**: I check the door for traps.')
      expect(text).toContain('**Ara** _(to the GM)_: I pocket the ruby.')

      const player = await app.inject({
        method: 'GET',
        url: `/api/sessions/${sessionId}/recap`,
        headers: { 'x-member-token': tokens[0]! },
      })
      expect(player.statusCode).toBe(401)
    })
  })
})
