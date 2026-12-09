import { create } from 'zustand'

/**
 * Open rules tabs, per campaign, kept in localStorage so they survive closing
 * the panel, a reload, and moving between the campaign page and the table.
 */

export type RulesTab = {
  id: string
  path: string
  /** Heading slug to land on. */
  heading: string | null
  /** Bumped when the tab is asked to land again (the same link clicked twice). */
  nonce: number
}

export type CampaignRules = {
  tabs: RulesTab[]
  /** `null` shows the index (search and browse). */
  active: string | null
}

type OpenOptions = { heading?: string | null; background?: boolean }

type RulesState = {
  byCampaign: Record<string, CampaignRules>
  width: number
  open: (campaignId: string, path: string, options?: OpenOptions) => void
  /** Moves the given tab to a different place in the current document. */
  land: (campaignId: string, tabId: string, heading: string | null) => void
  activate: (campaignId: string, tabId: string | null) => void
  close: (campaignId: string, tabId: string) => void
  closeAll: (campaignId: string) => void
  setWidth: (width: number) => void
}

const STORAGE_KEY = 'vtt.rules'
export const MIN_WIDTH = 300
export const DEFAULT_WIDTH = 440
export const maxWidth = () =>
  Math.max(MIN_WIDTH, Math.min(960, Math.round(window.innerWidth * 0.7)))

const EMPTY: CampaignRules = { tabs: [], active: null }

type Stored = { byCampaign?: Record<string, CampaignRules>; width?: number }

function load(): Stored {
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as Stored
    const byCampaign: Record<string, CampaignRules> = {}
    for (const [id, entry] of Object.entries(parsed.byCampaign ?? {})) {
      if (!entry || !Array.isArray(entry.tabs)) continue
      const tabs = entry.tabs
        .filter((tab) => typeof tab?.path === 'string' && typeof tab.id === 'string')
        .map((tab) => ({ id: tab.id, path: tab.path, heading: null, nonce: 0 }))
      const active = tabs.some((tab) => tab.id === entry.active) ? entry.active : null
      byCampaign[id] = { tabs, active }
    }
    return { byCampaign, width: typeof parsed.width === 'number' ? parsed.width : undefined }
  } catch {
    return {}
  }
}

const stored = load()
let counter = 0
const newTabId = () => `t${Date.now().toString(36)}${(counter++).toString(36)}`

export const useRules = create<RulesState>((set) => {
  const update = (campaignId: string, change: (current: CampaignRules) => CampaignRules) =>
    set((state) => ({
      byCampaign: {
        ...state.byCampaign,
        [campaignId]: change(state.byCampaign[campaignId] ?? EMPTY),
      },
    }))

  return {
    byCampaign: stored.byCampaign ?? {},
    width: stored.width ?? DEFAULT_WIDTH,

    open: (campaignId, path, { heading = null, background = false } = {}) =>
      update(campaignId, (current) => {
        // A document opens once: asking again focuses (and re-lands) its tab.
        const existing = current.tabs.find((tab) => tab.path === path)
        if (existing) {
          const tabs = current.tabs.map((tab) =>
            tab.id === existing.id ? { ...tab, heading, nonce: tab.nonce + 1 } : tab,
          )
          return { tabs, active: background ? current.active : existing.id }
        }
        const tab: RulesTab = { id: newTabId(), path, heading, nonce: 0 }
        // New tabs go right after the active one, like a browser.
        const at = current.tabs.findIndex((entry) => entry.id === current.active)
        const tabs = [...current.tabs]
        tabs.splice(at < 0 ? tabs.length : at + 1, 0, tab)
        return { tabs, active: background ? current.active : tab.id }
      }),

    land: (campaignId, tabId, heading) =>
      update(campaignId, (current) => ({
        ...current,
        tabs: current.tabs.map((tab) =>
          tab.id === tabId ? { ...tab, heading, nonce: tab.nonce + 1 } : tab,
        ),
      })),

    activate: (campaignId, tabId) =>
      update(campaignId, (current) => ({ ...current, active: tabId })),

    close: (campaignId, tabId) =>
      update(campaignId, (current) => {
        const index = current.tabs.findIndex((tab) => tab.id === tabId)
        if (index < 0) return current
        const tabs = current.tabs.filter((tab) => tab.id !== tabId)
        if (current.active !== tabId) return { ...current, tabs }
        // Closing the active tab focuses its neighbour, else the index.
        const next = tabs[index] ?? tabs[index - 1] ?? null
        return { tabs, active: next?.id ?? null }
      }),

    closeAll: (campaignId) => update(campaignId, () => EMPTY),

    setWidth: (width) =>
      set({ width: Math.round(Math.max(MIN_WIDTH, Math.min(maxWidth(), width))) }),
  }
})

export const useCampaignRules = (campaignId: string) =>
  useRules((state) => state.byCampaign[campaignId] ?? EMPTY)

useRules.subscribe((state) => {
  try {
    const byCampaign = Object.fromEntries(
      Object.entries(state.byCampaign).map(([id, entry]) => [
        id,
        {
          tabs: entry.tabs.map(({ id: tabId, path }) => ({ id: tabId, path })),
          active: entry.active,
        },
      ]),
    )
    globalThis.localStorage?.setItem(
      STORAGE_KEY,
      JSON.stringify({ byCampaign, width: state.width }),
    )
  } catch {
    /* storage full or blocked: tabs just won't persist */
  }
})
