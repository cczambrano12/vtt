import type { Scene, Token } from '@vtt/shared'
import { useEffect, useRef, useState } from 'react'
import { onDragPreview } from './preview'
import {
  TableStage as StageEngine,
  type MeasureReadout,
  type MoveIntent,
  type StageContextTarget,
  type StageReadout,
  type Tool,
} from './stage'

type StageStatus = 'booting' | 'ready' | 'error'

export type TableStageProps = {
  scene: Scene
  tokens: Token[]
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
}

/**
 * React owns the host element and the data mirror; the Pixi engine owns the
 * canvas. Zoom, drag and measure state deliberately stay inside the engine so a
 * 30/s pointer stream never re-renders the sidebar.
 */
export function TableStage(props: TableStageProps) {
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
      onContextLost: (lost) => {
        if (!disposed) setContextLost(lost)
      },
    })
    stageRef.current = stage

    const offPreview = onDragPreview((preview) => {
      stage.applyRemotePreview(preview.id, preview.x, preview.y)
    })

    const boot = async () => {
      try {
        // State can arrive before the renderer finishes booting; applying it
        // first means the first frame already shows the right map and tokens.
        stage.setScene(latest.current.scene)
        stage.setTokens(latest.current.tokens)
        stage.setSelection(latest.current.selectedIds)
        stage.setPermissions(latest.current.isGm, latest.current.selfMemberId)
        stage.setTool(latest.current.tool)
        await stage.start()
        if (disposed) return
        stage.setScene(latest.current.scene)
        stage.setTokens(latest.current.tokens)
        stage.setSelection(latest.current.selectedIds)
        stage.setTool(latest.current.tool)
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
          {status === 'error' ? 'WebGL is unavailable in this browser.' : 'Preparing the map…'}
        </div>
      )}
      {contextLost && (
        <div className="stage-overlay stage-overlay-warn" role="alert">
          Graphics context lost — restoring the map…
        </div>
      )}
    </div>
  )
}
