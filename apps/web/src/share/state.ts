import { create } from 'zustand'

/**
 * Screen-share UI state. Peer connections live in `session.ts`; this store
 * only holds what React draws: who is sharing, how each viewer's connection
 * is doing (GM), and the incoming stream (players).
 */

export type PeerStatus = 'connecting' | 'connected' | 'failed'
export type ViewerStatus = 'idle' | 'connecting' | 'live' | 'failed'

export type ShareState = {
  /** A share is live in this session (someone is sending). */
  active: boolean
  sharer: string | null

  /* GM side */
  hosting: boolean
  paused: boolean
  peers: Record<string, { memberId: string; status: PeerStatus }>
  hostError: string | null

  /* viewer side */
  viewer: ViewerStatus
  stream: MediaStream | null
  hidden: boolean
  large: boolean

  set: (patch: Partial<ShareState>) => void
  setPeer: (socketId: string, memberId: string, status: PeerStatus) => void
  dropPeer: (socketId: string) => void
  reset: () => void
}

const initial = {
  active: false,
  sharer: null,
  hosting: false,
  paused: false,
  peers: {},
  hostError: null,
  viewer: 'idle' as ViewerStatus,
  stream: null,
  hidden: false,
  large: false,
}

export const useShare = create<ShareState>()((set, get) => ({
  ...initial,
  set: (patch) => set(patch),
  setPeer: (socketId, memberId, status) =>
    set({ peers: { ...get().peers, [socketId]: { memberId, status } } }),
  dropPeer: (socketId) => {
    const peers = { ...get().peers }
    delete peers[socketId]
    set({ peers })
  },
  reset: () => set(initial),
}))

/** `getDisplayMedia` exists only on desktop browsers; tablets watch, they do not share. */
export const canShareScreen = (): boolean =>
  typeof navigator !== 'undefined' && typeof navigator.mediaDevices?.getDisplayMedia === 'function'
