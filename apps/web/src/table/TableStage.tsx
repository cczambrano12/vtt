import type {
  Drawing,
  Fog,
  IntentPayloadMap,
  Light,
  Scene,
  Token,
  Wall,
  WallCreate,
} from '@vtt/shared'
import { useEffect, useRef, useState } from 'react'
import { onStrokeSettled } from './draw/bus'
import type { DrawEditorState } from './draw/editor'
import { onDragPreview } from './preview'
import {
  TableStage as StageEngine,
  type MeasureReadout,
  type MoveIntent,
  type StageContextTarget,
  type StageReadout,
  type Tool,
} from './stage'
import type { WallEditorState } from './walls/editor'
import { useT } from '../i18n'
import type { GridPreview } from './layers/grid'

type StageStatus = 'booting' | 'ready' | 'error'

export type TableStageProps = {
  scene: Scene
  tokens: Token[]
  walls: Wall[]
  lights: Light[]
  /** The floor of a drawn scene. */
  drawing: Drawing | null
  /** Where the GM erased the darkness. */
  fog: Fog | null
  playerPreview?: boolean
  /** Token whose turn it is in combat (ringed on the map). */
  currentTurn?: string | null
  /** Draft grid calibration to draw over the map (GM), or null. */
  gridPreview?: GridPreview | null
  wallDebug?: boolean
  selectedIds: string[]
  isGm: boolean
  selfMemberId: string | null
  memberToken?: string
  tool: Tool
  onSelect: (ids: string[]) => void
  onContext: (target: StageContextTarget) => void
  onMeasure: (measure: MeasureReadout | null) => void
  onMove: (moves: MoveIntent[]) => void
  onPreview?: (id: string, x: number, y: number) => void
  onReadout?: (readout: StageReadout) => void
  onToolChange?: (tool: Tool) => void
  onDeleteSelection?: () => void
  onStage?: (stage: StageEngine | null) => void
  onDoorToggle?: (id: string, open: boolean) => void
  onWallBatch?: (batch: { put: WallCreate[]; del: string[] }) => void
  onWallEditor?: (state: WallEditorState) => void
  onStroke?: (stroke: IntentPayloadMap['map:draw']) => boolean
  onDrawEditor?: (state: DrawEditorState) => void
  onDrawHistory?: (step: 'undo' | 'redo') => void
  onFogStroke?: (stroke: IntentPayloadMap['fog:draw']) => boolean
  onFogEditor?: (state: DrawEditorState) => void
  onFogHistory?: (step: 'undo' | 'redo') => void
  onLightPlace?: (world: { x: number; y: number }) => void
  onLightMove?: (id: string, x: number, y: number) => void
  onLightSelect?: (id: string | null) => void
  onLightRemove?: (id: string) => void
  onPreviewChange?: (on: boolean) => void
  onRollShortcut?: () => void
}

/**
 * React owns the host element and the data mirror; the Pixi engine owns the
 * canvas. Zoom, drag and measure state deliberately stay inside the engine so a
 * 30/s pointer stream never re-renders the sidebar.
 */
export function TableStage(props: TableStageProps) {
  const t = useT()
  const hostRef = useRef<HTMLDivElement | null>(null)
  const stageRef = useRef<StageEngine | null>(null)
  const latest = useRef(props)
  latest.current = props

  const [status, setStatus] = useState<StageStatus>('booting')
  const [contextLost, setContextLost] = useState(false)

  useEffect(() => {
    const host = hostRef.current
    if (!host) return

    let disposed = false
    const stage = new StageEngine({
      host,
      memberToken: latest.current.memberToken,
      isGm: latest.current.isGm,
      selfMemberId: latest.current.selfMemberId,
      onSelect: (ids) => latest.current.onSelect(ids),
      onContext: (target) => latest.current.onContext(target),
      onMeasure: (measure) => latest.current.onMeasure(measure),
      onMove: (moves) => latest.current.onMove(moves),
      onPreview: (id, x, y) => latest.current.onPreview?.(id, x, y),
      onReadout: (readout) => latest.current.onReadout?.(readout),
      onToolChange: (tool) => latest.current.onToolChange?.(tool),
      onDeleteSelection: () => latest.current.onDeleteSelection?.(),
      onDoorToggle: (id, open) => latest.current.onDoorToggle?.(id, open),
      onWallBatch: (batch) => latest.current.onWallBatch?.(batch),
      onWallEditor: (state) => latest.current.onWallEditor?.(state),
      onStroke: (stroke) => latest.current.onStroke?.(stroke) ?? false,
      onDrawEditor: (state) => latest.current.onDrawEditor?.(state),
      onDrawHistory: (step) => latest.current.onDrawHistory?.(step),
      onFogStroke: (stroke) => latest.current.onFogStroke?.(stroke) ?? false,
      onFogEditor: (state) => latest.current.onFogEditor?.(state),
      onFogHistory: (step) => latest.current.onFogHistory?.(step),
      onLightPlace: (world) => latest.current.onLightPlace?.(world),
      onLightMove: (id, x, y) => latest.current.onLightMove?.(id, x, y),
      onLightSelect: (id) => latest.current.onLightSelect?.(id),
      onLightRemove: (id) => latest.current.onLightRemove?.(id),
      onPreviewChange: (on) => latest.current.onPreviewChange?.(on),
      onRollShortcut: () => latest.current.onRollShortcut?.(),
      onContextLost: (lost) => {
        if (!disposed) setContextLost(lost)
      },
    })
    stageRef.current = stage

    const offPreview = onDragPreview((preview) => {
      stage.applyRemotePreview(preview.id, preview.x, preview.y)
    })

    const offStrokes = onStrokeSettled((requestId) => stage.strokeSettled(requestId))

    const boot = async () => {
      try {
        // State can arrive before the renderer finishes booting; applying it
        // first means the first frame already shows the right map and tokens.
        stage.setScene(latest.current.scene)
        stage.setTokens(latest.current.tokens)
        stage.setWalls(latest.current.walls)
        stage.setLights(latest.current.lights)
        stage.setDrawing(latest.current.drawing)
        stage.setFog(latest.current.fog)
        stage.setSelection(latest.current.selectedIds)
        stage.setPermissions(latest.current.isGm, latest.current.selfMemberId)
        stage.setTool(latest.current.tool)
        await stage.start()
        if (disposed) return
        stage.setScene(latest.current.scene)
        stage.setTokens(latest.current.tokens)
        stage.setWalls(latest.current.walls)
        stage.setLights(latest.current.lights)
        stage.setDrawing(latest.current.drawing)
        stage.setFog(latest.current.fog)
        stage.setPlayerPreview(latest.current.playerPreview ?? false)
        stage.setCurrentTurn(latest.current.currentTurn ?? null)
        stage.setGridPreview(latest.current.gridPreview ?? null)
        stage.setSelection(latest.current.selectedIds)
        stage.setTool(latest.current.tool)
        stage.setWallDebug(latest.current.wallDebug ?? false)
        setStatus('ready')
        latest.current.onStage?.(stage)
      } catch (error) {
        console.error('Failed to start the table stage', error)
        if (!disposed) setStatus('error')
      }
    }

    void boot()

    return () => {
      disposed = true
      offPreview()
      offStrokes()
      latest.current.onStage?.(null)
      stageRef.current = null
      stage.destroy()
    }
  }, [])

  useEffect(() => {
    stageRef.current?.setScene(props.scene)
  }, [props.scene])

  useEffect(() => {
    stageRef.current?.setTokens(props.tokens)
  }, [props.tokens])

  useEffect(() => {
    stageRef.current?.setWalls(props.walls)
  }, [props.walls])

  useEffect(() => {
    stageRef.current?.setDrawing(props.drawing)
  }, [props.drawing])

  useEffect(() => {
    stageRef.current?.setFog(props.fog)
  }, [props.fog])

  useEffect(() => {
    stageRef.current?.setWallDebug(props.wallDebug ?? false)
  }, [props.wallDebug])

  useEffect(() => {
    stageRef.current?.setLights(props.lights)
  }, [props.lights])

  useEffect(() => {
    stageRef.current?.setPlayerPreview(props.playerPreview ?? false)
  }, [props.playerPreview])

  useEffect(() => {
    stageRef.current?.setCurrentTurn(props.currentTurn ?? null)
  }, [props.currentTurn])

  useEffect(() => {
    stageRef.current?.setGridPreview(props.gridPreview ?? null)
  }, [props.gridPreview])

  useEffect(() => {
    stageRef.current?.setSelection(props.selectedIds)
  }, [props.selectedIds])

  useEffect(() => {
    stageRef.current?.setPermissions(props.isGm, props.selfMemberId)
  }, [props.isGm, props.selfMemberId])

  useEffect(() => {
    stageRef.current?.setTool(props.tool)
  }, [props.tool])

  return (
    <div
      ref={hostRef}
      className="vtt-stage"
      data-status={status}
      data-context-lost={contextLost ? 'true' : 'false'}
    >
      {status !== 'ready' && (
        <div className="stage-overlay" role="status">
          {status === 'error' ? t('stage.noWebgl') : t('stage.preparing')}
        </div>
      )}
      {contextLost && (
        <div className="stage-overlay stage-overlay-warn" role="alert">
          {t('stage.lost')}
        </div>
      )}
    </div>
  )
}
