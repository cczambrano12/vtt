import type { Member, Patch, Scene, Snapshot, Token } from '@vtt/shared'
import { beforeEach, describe, expect, it } from 'vitest'
import { useTableStore } from '../src/store/table'

const SESSION = 'ses_test'

const scene = (overrides: Partial<Scene> = {}): Scene => ({
  id: 'scn_1',
  campaignId: 'cmp_1',
  name: 'The Sunken Vault',
  sort: 0,
  mapKind: 'image',
  mapAssetId: null,
  gridType: 'square',
  gridSize: 100,
  hexOrientation: 'pointy',
  offsetX: 0,
  offsetY: 0,
  width: 3000,
  height: 2000,
  ambientLight: 0,
  revealedHexes: [],
  createdAt: 1,
  updatedAt: 1,
  ...overrides,
})

const member = (overrides: Partial<Member> = {}): Member => ({
  id: 'mem_player',
  sessionId: SESSION,
  role: 'player',
  displayName: 'Ara',
  color: '#8ab4f8',
  diceTheme: 'shadowdark',
  lastSeen: 1,
  ...overrides,
})

const token = (overrides: Partial<Token> = {}): Token => ({
  id: 'tok_1',
  sceneId: 'scn_1',
  name: 'Ogre',
  kind: 'monster',
  assetId: null,
  x: 1000,
  y: 800,
  w: 90,
  h: 90,
  rotation: 0,
  z: 0,
  locked: false,
  ownerMemberId: null,
  stats: {},
  conditions: [],
  light: null,
  createdAt: 1,
  updatedAt: 1,
  ...overrides,
})

const snapshot = (overrides: Partial<Snapshot> = {}): Snapshot => ({
  rev: 4,
  scene: scene(),
  tokens: [token()],
  walls: [],
  lights: [],
  members: [member()],
  isGm: false,
  selfMemberId: 'mem_player',
  recentRolls: [],
  recentChat: [],
  state: { combat: null, handout: null },
  drawing: null,
  fog: null,
  ...overrides,
})

const put = (
  coll: 'tokens' | 'scene' | 'members' | 'drawing',
  id: string,
  data: unknown,
): Patch => ({
  rev: 5,
  ops: [{ op: 'put', coll, id, data }],
})

const reset = () => {
  useTableStore.getState().begin(SESSION)
}

describe('table store', () => {
  beforeEach(reset)

  it('loads a snapshot and marks the table live', () => {
    useTableStore.getState().applySnapshot(snapshot())

    const state = useTableStore.getState()
    expect(state.status).toBe('live')
    expect(state.rev).toBe(4)
    expect(state.scene?.name).toBe('The Sunken Vault')
    expect(state.tokens.tok_1?.name).toBe('Ogre')
    expect(state.members.mem_player?.displayName).toBe('Ara')
    expect(state.selfMemberId).toBe('mem_player')
    expect(state.isGm).toBe(false)
    expect(state.online).toEqual(['mem_player'])
  })

  it('rejects a malformed snapshot instead of half-loading it', () => {
    expect(() =>
      useTableStore.getState().applySnapshot({ ...snapshot(), scene: { ...scene(), width: -1 } }),
    ).toThrow()
    expect(useTableStore.getState().scene).toBeNull()
  })

  it('applies a put exactly one revision ahead', () => {
    useTableStore.getState().applySnapshot(snapshot())
    const moved = token({ x: 1400, y: 900 })

    const result = useTableStore.getState().applyPatch(put('tokens', moved.id, moved))

    expect(result).toBe('ok')
    const state = useTableStore.getState()
    expect(state.rev).toBe(5)
    expect(state.tokens.tok_1?.x).toBe(1400)
  })

  it('applies a scene put without touching tokens', () => {
    useTableStore.getState().applySnapshot(snapshot())
    const result = useTableStore
      .getState()
      .applyPatch(put('scene', 'scn_1', scene({ ambientLight: 0.4, name: 'Flooded Hall' })))

    expect(result).toBe('ok')
    const state = useTableStore.getState()
    expect(state.scene?.name).toBe('Flooded Hall')
    expect(state.scene?.ambientLight).toBeCloseTo(0.4)
    expect(state.tokens.tok_1).toBeDefined()
  })

  it('keeps the floor of a drawn scene, whole or not at all', () => {
    const drawing = {
      sceneId: 'scn_1',
      rings: [
        [
          [0, 0],
          [100, 0],
          [100, 100],
        ],
      ],
      canUndo: true,
      canRedo: false,
      updatedAt: 2,
    }
    const { applySnapshot, applyPatch } = useTableStore.getState()
    applySnapshot(snapshot())
    expect(useTableStore.getState().drawing).toBeNull()
    expect(applyPatch(put('drawing', 'scn_1', drawing))).toBe('ok')
    expect(useTableStore.getState().drawing).toEqual(drawing)
    const broken = { ...put('drawing', 'scn_1', { ...drawing, rings: [[[0, 0]]] }), rev: 6 }
    expect(applyPatch(broken)).toBe('gap')
    expect(useTableStore.getState().drawing).toEqual(drawing)
    reset()
    expect(useTableStore.getState().drawing).toBeNull()
  })

  it('deletes a token on a del op', () => {
    useTableStore.getState().applySnapshot(snapshot())
    const result = useTableStore.getState().applyPatch({
      rev: 5,
      ops: [{ op: 'del', coll: 'tokens', id: 'tok_1' }],
    })

    expect(result).toBe('ok')
    expect(useTableStore.getState().tokens.tok_1).toBeUndefined()
  })

  it('reports stale patches and keeps state', () => {
    useTableStore.getState().applySnapshot(snapshot({ rev: 4 }))

    const result = useTableStore
      .getState()
      .applyPatch({ rev: 4, ops: [{ op: 'del', coll: 'tokens', id: 'tok_1' }] })

    expect(result).toBe('stale')
    expect(useTableStore.getState().tokens.tok_1).toBeDefined()
  })

  it('reports a revision gap and keeps state', () => {
    useTableStore.getState().applySnapshot(snapshot({ rev: 4 }))

    const gap = useTableStore
      .getState()
      .applyPatch({ rev: 7, ops: [{ op: 'del', coll: 'tokens', id: 'tok_1' }] })

    expect(gap).toBe('gap')
    expect(useTableStore.getState().rev).toBe(4)
    expect(useTableStore.getState().tokens.tok_1).toBeDefined()
  })

  it('rejects a malformed op atomically', () => {
    useTableStore.getState().applySnapshot(snapshot())
    const result = useTableStore
      .getState()
      .applyPatch(put('tokens', 'tok_1', { ...token(), name: '' }))

    expect(result).toBe('gap')
    const state = useTableStore.getState()
    expect(state.rev).toBe(4)
    expect(state.tokens.tok_1?.name).toBe('Ogre')
  })

  it('merges presence and ignores an unreadable member', () => {
    useTableStore.getState().applySnapshot(snapshot())
    const second = member({ id: 'mem_second', displayName: 'Bram', color: '#8fd6a0' })

    useTableStore.getState().setPresence([member(), second, { id: 'mem_bad' } as unknown as Member])

    const state = useTableStore.getState()
    expect(state.online).toEqual(['mem_player', 'mem_second', 'mem_bad'])
    expect(state.members.mem_second?.displayName).toBe('Bram')
    expect(state.members.mem_bad).toBeUndefined()
  })

  it('moves a token optimistically before the server confirms', () => {
    useTableStore.getState().applySnapshot(snapshot())

    useTableStore.getState().optimisticMove('tok_1', 2200, 1500)

    expect(useTableStore.getState().tokens.tok_1?.x).toBe(2200)
    expect(useTableStore.getState().tokens.tok_1?.y).toBe(1500)
    expect(useTableStore.getState().rev).toBe(4)
  })

  it('ignores an optimistic move for an unknown token', () => {
    useTableStore.getState().applySnapshot(snapshot())

    useTableStore.getState().optimisticMove('tok_missing', 10, 10)

    expect(useTableStore.getState().tokens.tok_missing).toBeUndefined()
  })

  it('selects, extends and clears a token selection', () => {
    useTableStore.getState().applySnapshot(
      snapshot({
        tokens: [token(), token({ id: 'tok_2', name: 'Ara', kind: 'pc' })],
      }),
    )

    useTableStore.getState().selectToken('tok_1')
    expect(useTableStore.getState().selectedTokenIds).toEqual(['tok_1'])

    useTableStore.getState().selectToken('tok_2', true)
    expect(useTableStore.getState().selectedTokenIds).toEqual(['tok_1', 'tok_2'])

    useTableStore.getState().selectToken('tok_1', true)
    expect(useTableStore.getState().selectedTokenIds).toEqual(['tok_2'])

    useTableStore.getState().selectToken(null)
    expect(useTableStore.getState().selectedTokenIds).toEqual([])
  })

  it('drops deleted tokens from the selection', () => {
    useTableStore
      .getState()
      .applySnapshot(
        snapshot({ tokens: [token(), token({ id: 'tok_2', name: 'Ara', kind: 'pc' })] }),
      )
    useTableStore.getState().selectTokens(['tok_1', 'tok_2'])

    useTableStore.getState().applyPatch({
      rev: 5,
      ops: [{ op: 'del', coll: 'tokens', id: 'tok_2' }],
    })

    expect(useTableStore.getState().selectedTokenIds).toEqual(['tok_1'])
  })

  it('keeps untouched collections by reference so unrelated views do not re-render', () => {
    useTableStore.getState().applySnapshot(snapshot({ tokens: [token()] }))
    const before = useTableStore.getState()
    const result = useTableStore.getState().applyPatch({
      rev: before.rev + 1,
      ops: [{ op: 'put', coll: 'tokens', id: 'tok_1', data: { ...token(), x: 900 } }],
    })
    expect(result).toBe('ok')
    const after = useTableStore.getState()
    expect(after.tokens).not.toBe(before.tokens)
    expect(after.walls).toBe(before.walls)
    expect(after.lights).toBe(before.lights)
    expect(after.members).toBe(before.members)
  })

  it('keeps a rejection message through a quiet resync, clears it after a reconnect', () => {
    useTableStore.getState().applySnapshot(snapshot())
    useTableStore.getState().noteProblem('That door is closed.')

    // Quiet resync: still live, so the message the player needs stays up.
    useTableStore.getState().applySnapshot(snapshot())
    expect(useTableStore.getState().problem).toBe('That door is closed.')

    // A reconnect replaces the message and the snapshot clears it.
    useTableStore.getState().setStatus('reconnecting', 'Resyncing…')
    useTableStore.getState().applySnapshot(snapshot())
    expect(useTableStore.getState().problem).toBeNull()
  })

  it('keeps recent rolls from the snapshot and ignores a retried roll it already has', () => {
    const roll = {
      id: 'rol_1',
      sessionId: SESSION,
      memberId: 'mem_player',
      formula: '1d20',
      label: '',
      dice: [{ sides: 20, face: 12, dropped: false }],
      modifier: 0,
      total: 12,
      secret: false,
      theme: 'ruby',
      requestId: 'req_abcdefgh',
      at: 5,
    }
    useTableStore.getState().applySnapshot(snapshot({ recentRolls: [roll] }))
    expect(useTableStore.getState().rolls).toHaveLength(1)
    expect(useTableStore.getState().addRoll(roll)).toBe(false)
    expect(useTableStore.getState().addRoll({ ...roll, id: 'rol_2', total: 3 })).toBe(true)
    expect(useTableStore.getState().rolls.map((entry) => entry.id)).toEqual(['rol_1', 'rol_2'])
  })

  it('applies session state patches and keeps chat in order without duplicates', () => {
    useTableStore.getState().applySnapshot(snapshot())
    const combat = {
      round: 1,
      turn: 0,
      entries: [
        { id: 'cbt_1', tokenId: 'tok_1', name: 'Ara', side: 'party' as const, initiative: 14 },
      ],
    }
    const result = useTableStore.getState().applyPatch({
      rev: 5,
      ops: [{ op: 'put', coll: 'session', id: SESSION, data: { combat, handout: null } }],
    })
    expect(result).toBe('ok')
    expect(useTableStore.getState().sessionState.combat?.entries[0]?.initiative).toBe(14)

    const message = {
      id: 'msg_1',
      sessionId: SESSION,
      memberId: 'mem_player',
      body: 'Hi',
      whisper: false,
      at: 1,
    }
    useTableStore.getState().addChat(message)
    useTableStore.getState().addChat(message)
    expect(useTableStore.getState().chat).toHaveLength(1)
  })

  it('accepts an empty patch as a revision step (a change this player may not see)', () => {
    useTableStore.getState().applySnapshot(snapshot())
    expect(useTableStore.getState().applyPatch({ rev: 5, ops: [] })).toBe('ok')
    expect(useTableStore.getState().rev).toBe(5)
  })

  it('ends the table with a reason', () => {
    useTableStore.getState().applySnapshot(snapshot())

    useTableStore.getState().end('The GM ended the session.')

    const state = useTableStore.getState()
    expect(state.status).toBe('ended')
    expect(state.problem).toBe('The GM ended the session.')
  })
})
