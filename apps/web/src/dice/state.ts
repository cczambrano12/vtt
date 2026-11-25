import type { RollMode } from '@vtt/shared'
import { create } from 'zustand'

/**
 * Dice UI state that does not belong in the synced table mirror: the tray's
 * settings, and which rolls have finished animating (a result is shown only
 * once its dice have landed, so the card never spoils the tumble).
 */

const SOUND_KEY = 'vtt.diceSound'

const storedSound = (): boolean => {
  try {
    return localStorage.getItem(SOUND_KEY) !== 'off'
  } catch {
    return true
  }
}

export type DiceState = {
  trayOpen: boolean
  mode: RollMode
  modifier: number
  secret: boolean
  sound: boolean
  /** Roll id → when it was revealed (ms). */
  revealed: Record<string, number>
  /** Bumped to ask the tray to focus its formula field (the R key). */
  focusRequest: number

  setTray: (open: boolean) => void
  openForTyping: () => void
  setMode: (mode: RollMode) => void
  setModifier: (modifier: number) => void
  setSecret: (secret: boolean) => void
  setSound: (sound: boolean) => void
  reveal: (id: string, at?: number) => void
  revealAll: (ids: string[]) => void
}

export const useDice = create<DiceState>()((set, get) => ({
  trayOpen: false,
  mode: 'normal',
  modifier: 0,
  secret: false,
  sound: storedSound(),
  revealed: {},
  focusRequest: 0,

  setTray: (trayOpen) => set({ trayOpen }),
  openForTyping: () => set({ trayOpen: true, focusRequest: get().focusRequest + 1 }),
  setMode: (mode) => set({ mode }),
  setModifier: (modifier) => set({ modifier: Math.max(-20, Math.min(20, modifier)) }),
  setSecret: (secret) => set({ secret }),
  setSound: (sound) => {
    try {
      localStorage.setItem(SOUND_KEY, sound ? 'on' : 'off')
    } catch {
      /* private mode */
    }
    set({ sound })
  },
  reveal: (id, at = Date.now()) => {
    if (get().revealed[id]) return
    set({ revealed: { ...get().revealed, [id]: at } })
  },
  // History from a snapshot: known, but too old to pop a result card.
  revealAll: (ids) => {
    const revealed = { ...get().revealed }
    for (const id of ids) revealed[id] ??= 1
    set({ revealed })
  },
}))
