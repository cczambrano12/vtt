import {
  ChatMessage,
  Drawing,
  Fog,
  Light,
  Member,
  Patch,
  RollResult,
  Scene,
  SessionState,
  Snapshot,
  Token,
  Wall,
} from '@vtt/shared'
import { syncServerClock } from '../app/clock'
import { create } from 'zustand'

export type ConnectionStatus = 'connecting' | 'live' | 'reconnecting' | 'offline' | 'ended'

export type PatchResult = 'ok' | 'gap' | 'stale'

type Collections = {
  tokens: Record<string, Token>
  walls: Record<string, Wall>
  lights: Record<string, Light>
  members: Record<string, Member>
}

export type TableState = Collections & {
  sessionId: string | null
  status: ConnectionStatus
  rev: number
  scene: Scene | null
  /** The floor of a drawn scene; null when the scene shows an image. */
  drawing: Drawing | null
  /** Where the GM erased the darkness. */
  fog: Fog | null
  online: string[]
  isGm: boolean
  selfMemberId: string | null
  hostOnline: boolean
  problem: string | null
  selectedTokenIds: string[]
  /** Recent rolls this client may see, oldest first. */
  rolls: RollResult[]
  /** Recent chat this client may see, oldest first. */
  chat: ChatMessage[]
  /** Combat tracker and the shown handout. */
  sessionState: SessionState

  begin: (sessionId: string) => void
  setStatus: (status: ConnectionStatus, problem?: string | null) => void
  applySnapshot: (snapshot: Snapshot) => void
  applyPatch: (patch: Patch) => PatchResult
  setPresence: (members: Member[]) => void
  setHostOnline: (online: boolean) => void
  selectToken: (id: string | null, additive?: boolean) => void
  selectTokens: (ids: string[]) => void
  clearSelection: () => void
  optimisticMove: (id: string, x: number, y: number) => void
  noteProblem: (message: string | null) => void
  /** Adds a live roll; returns false when it is already known (a retried request). */
  addRoll: (roll: RollResult) => boolean
  addChat: (message: ChatMessage) => void
  end: (reason: string) => void
}

const ROLL_HISTORY = 50
const CHAT_HISTORY = 200

const emptyCollections = (): Collections => ({ tokens: {}, walls: {}, lights: {}, members: {} })

/**
 * Client-side mirror of one session. The server is authoritative: every patch
 * is applied only when its `rev` is exactly one past the local rev. Anything
 * else (a gap, a duplicate, malformed data) leaves the state untouched and the
 * caller requests a fresh snapshot.
 */
export const useTableStore = create<TableState>()((set, get) => ({
  ...emptyCollections(),
  sessionId: null,
  status: 'connecting',
  rev: 0,
  scene: null,
  drawing: null,
  fog: null,
  online: [],
  isGm: false,
  selfMemberId: null,
  hostOnline: true,
  problem: null,
  selectedTokenIds: [],
  rolls: [],
  chat: [],
  sessionState: { combat: null, handout: null },

  begin: (sessionId) =>
    set({
      ...emptyCollections(),
      sessionId,
      status: 'connecting',
      rev: 0,
      scene: null,
      drawing: null,
      fog: null,
      online: [],
      isGm: false,
      selfMemberId: null,
      hostOnline: true,
      problem: null,
      selectedTokenIds: [],
      rolls: [],
      chat: [],
      sessionState: { combat: null, handout: null },
    }),

  setStatus: (status, problem = null) => set({ status, problem }),

  applySnapshot: (snapshot) => {
    const parsed = Snapshot.parse(snapshot)
    syncServerClock(parsed.serverNow)
    const tokens: Record<string, Token> = {}
    const walls: Record<string, Wall> = {}
    const lights: Record<string, Light> = {}
    const members: Record<string, Member> = {}
    for (const token of parsed.tokens) tokens[token.id] = token
    for (const wall of parsed.walls) walls[wall.id] = wall
    for (const light of parsed.lights) lights[light.id] = light
    for (const member of parsed.members) members[member.id] = member

    set({
      status: 'live',
      rev: parsed.rev,
      scene: parsed.scene,
      tokens,
      walls,
      lights,
      members,
      isGm: parsed.isGm,
      selfMemberId: parsed.selfMemberId,
      online: [parsed.selfMemberId],
      // A quiet resync while live keeps the error that triggered it on screen;
      // recovering from a reconnect clears the stale connection message.
      problem: get().status === 'live' ? get().problem : null,
      selectedTokenIds: get().selectedTokenIds.filter((id) => tokens[id] !== undefined),
      rolls: parsed.recentRolls,
      chat: parsed.recentChat,
      sessionState: parsed.state,
      drawing: parsed.drawing,
      fog: parsed.fog,
    })
  },

  applyPatch: (patch) => {
    const current = get()
    if (patch.rev <= current.rev) return 'stale'
    if (patch.rev !== current.rev + 1) return 'gap'

    // Only the collections a patch touches get a new reference, so a token
    // move does not re-render (or re-feed the stage with) unchanged walls.
    const touched = new Set(patch.ops.map((op) => op.coll))
    const tokens = touched.has('tokens') ? { ...current.tokens } : current.tokens
    const walls = touched.has('walls') ? { ...current.walls } : current.walls
    const lights = touched.has('lights') ? { ...current.lights } : current.lights
    const members = touched.has('members') ? { ...current.members } : current.members
    let scene = current.scene
    let sessionState = current.sessionState
    let drawing = current.drawing
    let fog = current.fog

    try {
      for (const op of patch.ops) {
        if (op.op === 'put') {
          if (op.coll === 'tokens') tokens[op.id] = Token.parse(op.data)
          else if (op.coll === 'walls') walls[op.id] = Wall.parse(op.data)
          else if (op.coll === 'lights') lights[op.id] = Light.parse(op.data)
          else if (op.coll === 'members') members[op.id] = Member.parse(op.data)
          else if (op.coll === 'scene') scene = Scene.parse(op.data)
          else if (op.coll === 'session') sessionState = SessionState.parse(op.data)
          else if (op.coll === 'drawing') drawing = Drawing.parse(op.data)
          else if (op.coll === 'fog') fog = Fog.parse(op.data)
        } else if (op.coll === 'tokens') {
          delete tokens[op.id]
        } else if (op.coll === 'walls') {
          delete walls[op.id]
        } else if (op.coll === 'lights') {
          delete lights[op.id]
        } else if (op.coll === 'members') {
          delete members[op.id]
        }
      }
    } catch {
      // Malformed or partially-unknown payload: never half-apply it.
      return 'gap'
    }

    set({
      rev: patch.rev,
      tokens,
      walls,
      lights,
      members,
      scene,
      drawing,
      fog,
      sessionState,
      selectedTokenIds: touched.has('tokens')
        ? current.selectedTokenIds.filter((id) => tokens[id] !== undefined)
        : current.selectedTokenIds,
    })
    return 'ok'
  },

  setPresence: (presence) => {
    const members = { ...get().members }
    for (const member of presence) {
      try {
        const parsed = Member.parse(member)
        members[parsed.id] = parsed
      } catch {
        // Ignore an unreadable member rather than dropping the whole roster.
      }
    }
    set({ members, online: presence.map((member) => member.id) })
  },

  setHostOnline: (hostOnline) => set({ hostOnline }),

  selectToken: (id, additive = false) => {
    if (id === null) {
      set({ selectedTokenIds: [] })
      return
    }
    const current = get().selectedTokenIds
    if (!additive) {
      set({ selectedTokenIds: [id] })
      return
    }
    set({
      selectedTokenIds: current.includes(id)
        ? current.filter((entry) => entry !== id)
        : [...current, id],
    })
  },

  selectTokens: (selectedTokenIds) => set({ selectedTokenIds }),

  clearSelection: () => set({ selectedTokenIds: [] }),

  optimisticMove: (id, x, y) => {
    const token = get().tokens[id]
    if (!token) return
    set({ tokens: { ...get().tokens, [id]: { ...token, x, y } } })
  },

  noteProblem: (problem) => set({ problem }),

  addChat: (message) => {
    const parsed = ChatMessage.parse(message)
    if (get().chat.some((entry) => entry.id === parsed.id)) return
    set({ chat: [...get().chat, parsed].slice(-CHAT_HISTORY) })
  },

  addRoll: (roll) => {
    const parsed = RollResult.parse(roll)
    if (get().rolls.some((entry) => entry.id === parsed.id)) return false
    set({ rolls: [...get().rolls, parsed].slice(-ROLL_HISTORY) })
    return true
  },

  end: (reason) => set({ status: 'ended', problem: reason }),
}))
