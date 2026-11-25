import type { TokenCreate } from '@vtt/shared'
import { screenToWorld } from '../canvas/coords'
import { sendIntent } from '../app/socket'
import { useTableStore } from '../store/table'
import { TableStage, type Tool } from './stage'
import { tokenSizeForCells } from './token-visuals'

/**
 * Opt-in test hook. Only mounted when the URL has `?debug=1`, so a normal table
 * keeps `window` clean. The E2E run uses it to add a hundred tokens, sample the
 * frame rate and address tokens that live inside the canvas rather than the DOM.
 */

export type VttDebug = {
  ready: () => boolean
  state: typeof useTableStore.getState
  send: typeof sendIntent
  camera: () => ReturnType<TableStage['getCamera']>
  setCamera: (x: number, y: number, scale?: number) => void
  fit: () => void
  zoom: (factor: number) => void
  tokenScreen: (id: string) => { x: number; y: number } | null
  tokenClient: (id: string) => { x: number; y: number } | null
  /** Page coordinates of a world point, for driving real mouse events. */
  worldClient: (x: number, y: number) => { x: number; y: number }
  wallState: () => ReturnType<TableStage['walls']['state']>
  editorWalls: () => number
  lighting: () => ReturnType<TableStage['lightingStats']>
  lightPolygons: () => Record<string, [number, number][]>
  canSee: (x: number, y: number) => boolean
  preview: (on: boolean) => void
  input: () => ReturnType<TableStage['inputState']>
  screenSize: () => { width: number; height: number }
  perf: () => ReturnType<TableStage['perf']>
  bench: (frames?: number) => ReturnType<TableStage['bench']>
  tool: (tool: Tool) => void
  select: (ids: string[]) => void
  addToken: (name: string, overrides?: Partial<TokenCreate>) => void
  clearMeasure: () => void
}

declare global {
  interface Window {
    __vtt?: VttDebug
  }
}

export function installDebug(stage: TableStage): () => void {
  if (typeof window === 'undefined') return () => {}
  if (!new URLSearchParams(window.location.search).has('debug')) return () => {}

  const api: VttDebug = {
    ready: () => stage.isReady(),
    state: () => useTableStore.getState(),
    send: sendIntent,
    camera: () => stage.getCamera(),
    setCamera: (x, y, scale) => {
      const camera = stage.getCamera()
      stage.setCamera({ x, y, scale: scale ?? camera.scale })
    },
    fit: () => stage.fit(),
    zoom: (factor) => stage.zoomBy(factor),
    tokenScreen: (id) => stage.tokenScreen(id),
    tokenClient: (id) => {
      const local = stage.tokenScreen(id)
      if (!local) return null
      const canvas = stageCanvas()
      if (!canvas) return local
      const rect = canvas.getBoundingClientRect()
      return { x: rect.left + local.x, y: rect.top + local.y }
    },
    worldClient: (x, y) => {
      const local = stage.worldToScreen({ x, y })
      const canvas = stageCanvas()
      if (!canvas) return local
      const rect = canvas.getBoundingClientRect()
      return { x: rect.left + local.x, y: rect.top + local.y }
    },
    wallState: () => stage.walls.state(),
    editorWalls: () => stage.walls.walls.size,
    lighting: () => stage.lightingStats(),
    lightPolygons: () => stage.lightPolygons(),
    canSee: (x, y) => stage.canSee({ x, y }),
    preview: (on) => stage.setPlayerPreview(on),
    input: () => stage.inputState(),
    screenSize: () => stage.screenSize(),
    perf: () => stage.perf(),
    bench: (frames) => stage.bench(frames),
    tool: (tool) => stage.setTool(tool),
    select: (ids) => useTableStore.getState().selectTokens(ids),
    addToken: (name, overrides) => {
      const state = useTableStore.getState()
      const scene = state.scene
      if (!scene) return
      const camera = stage.getCamera()
      const size = stage.screenSize()
      const center = screenToWorld({ x: size.width / 2, y: size.height / 2 }, camera)
      const footprint = tokenSizeForCells(1, scene.gridSize)
      const token: TokenCreate = {
        name,
        kind: 'npc',
        assetId: null,
        x: Math.min(scene.width, Math.max(0, center.x)),
        y: Math.min(scene.height, Math.max(0, center.y)),
        w: footprint.w,
        h: footprint.h,
        rotation: 0,
        z: 0,
        locked: false,
        ownerMemberId: null,
        stats: {},
        conditions: [],
        light: null,
        ...overrides,
      }
      sendIntent('token:add', { token })
    },
    clearMeasure: () => stage.clearMeasure(),
  }

  window.__vtt = api
  return () => {
    if (window.__vtt === api) delete window.__vtt
  }
}

function stageCanvas(): HTMLCanvasElement | null {
  const canvas = document.querySelector('.vtt-stage canvas')
  return canvas instanceof HTMLCanvasElement ? canvas : null
}
