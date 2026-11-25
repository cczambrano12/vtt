import { useQuery } from '@tanstack/react-query'
import type { Member, Scene, SessionDetail, Token, TokenPatch } from '@vtt/shared'
import { useEffect, useMemo, useRef, useState } from 'react'
import { getSession, loadMember } from '../app/api'
import { Link } from '../app/router'
import { connectTable, disconnectTable, sendIntent } from '../app/socket'
import { screenToWorld } from '../canvas/coords'
import { useTableStore, type ConnectionStatus } from '../store/table'
import { ContextMenu, type ContextAction } from '../table/ContextMenu'
import { installDebug } from '../table/debug'
import { MeasureHud } from '../table/MeasureHud'
import { Sidebar } from '../table/Sidebar'
import { TableStage } from '../table/TableStage'
import { Toolbar } from '../table/Toolbar'
import type {
  MeasureReadout,
  MoveIntent,
  StageContextTarget,
  StageReadout,
  TableStage as StageEngine,
  Tool,
} from '../table/stage'
import { Loading } from '../ui/common'

type Fallback = {
  campaign: { id: string; name: string }
  scene: Scene
}

export function Table({ sessionId }: { sessionId: string }) {
  const member = useMemo(() => loadMember(sessionId), [sessionId])
  const gm = useQuery({
    queryKey: ['session', sessionId],
    queryFn: () => getSession(sessionId),
    retry: 0,
    enabled: member === null,
  })

  if (member) {
    return (
      <TableScreen
        sessionId={sessionId}
        memberToken={member.memberToken}
        fallback={{ campaign: member.campaign, scene: member.scene }}
      />
    )
  }
  if (gm.isPending) return <Loading label="Opening the table…" />
  if (gm.isError) return <NoSeat />
  return <TableScreen sessionId={sessionId} fallback={fromDetail(gm.data)} />
}

function fromDetail(detail: SessionDetail): Fallback {
  return { campaign: detail.campaign, scene: detail.scene }
}

function NoSeat() {
  return (
    <div className="page narrow">
      <div className="hero">
        <span className="hero-mark" aria-hidden="true">
          ◆
        </span>
        <h1>No seat on this table</h1>
        <p className="lede">
          Open the invite link the GM sent you. If you were already playing, ask for a fresh link.
        </p>
      </div>
      <Link href="/" className="btn">
        Back to the lobby
      </Link>
    </div>
  )
}

const STATUS_LABEL: Record<ConnectionStatus, string> = {
  connecting: 'connecting…',
  live: 'live',
  reconnecting: 'reconnecting…',
  offline: 'offline',
  ended: 'ended',
}

function useTableConnection(sessionId: string, memberToken?: string): void {
  useEffect(() => {
    connectTable(sessionId, memberToken)
    return () => disconnectTable()
  }, [sessionId, memberToken])
}

function TableScreen({
  sessionId,
  memberToken,
  fallback,
}: {
  sessionId: string
  memberToken?: string
  fallback: Fallback
}) {
  useTableConnection(sessionId, memberToken)

  const scene = useTableStore((state) => state.scene) ?? fallback.scene
  const campaign = fallback.campaign
  const tokens = useTableStore((state) => state.tokens)
  const members = useTableStore((state) => state.members)
  const online = useTableStore((state) => state.online)
  const status = useTableStore((state) => state.status)
  const rev = useTableStore((state) => state.rev)
  const isGm = useTableStore((state) => state.isGm)
  const selfMemberId = useTableStore((state) => state.selfMemberId)
  const hostOnline = useTableStore((state) => state.hostOnline)
  const problem = useTableStore((state) => state.problem)
  const selectedIds = useTableStore((state) => state.selectedTokenIds)
  const selectTokens = useTableStore((state) => state.selectTokens)
  const clearSelection = useTableStore((state) => state.clearSelection)
  const noteProblem = useTableStore((state) => state.noteProblem)

  // Memoised so cursor readouts and FPS updates (which re-render this screen)
  // do not hand the stage a "new" token list and force a full canvas frame.
  const tokenList = useMemo(() => Object.values(tokens), [tokens])
  const memberList = useMemo(() => Object.values(members), [members])
  const self = selfMemberId ? members[selfMemberId] : undefined

  const stageRef = useRef<StageEngine | null>(null)
  const debugCleanup = useRef<(() => void) | null>(null)

  const [tool, setTool] = useState<Tool>('select')
  const [measure, setMeasure] = useState<MeasureReadout | null>(null)
  const [readout, setReadout] = useState<StageReadout>({ scale: 1, cursor: null })
  const [fps, setFps] = useState(0)
  const [sidebarOpen, setSidebarOpen] = useState(true)
  const [context, setContext] = useState<{
    target: StageContextTarget
    bounds: { width: number; height: number }
  } | null>(null)

  useEffect(
    () => () => {
      debugCleanup.current?.()
      debugCleanup.current = null
    },
    [],
  )

  const handleStage = (stage: StageEngine | null) => {
    stageRef.current = stage
    debugCleanup.current?.()
    debugCleanup.current = null
    if (!stage) return
    debugCleanup.current = installDebug(stage)
    const camera = stage.getCamera()
    setReadout({ scale: camera.scale, cursor: null })
    setFps(stage.perf().fps)
  }

  const handleReadout = (next: StageReadout) => {
    setReadout(next)
    const nextFps = stageRef.current?.perf().fps ?? 0
    setFps((previous) => (Math.abs(previous - nextFps) > 2 ? nextFps : previous))
  }

  const handleMove = (moves: MoveIntent[]) => {
    const store = useTableStore.getState()
    for (const move of moves) {
      store.optimisticMove(move.id, move.x, move.y)
      sendIntent('token:move', move)
    }
  }

  const handleDeleteSelection = () => {
    for (const id of selectedIds) sendIntent('token:remove', { id })
    clearSelection()
  }

  const centerFor = () => {
    const stage = stageRef.current
    if (!stage) return { x: scene.width / 2, y: scene.height / 2 }
    const size = stage.screenSize()
    return screenToWorld({ x: size.width / 2, y: size.height / 2 }, stage.getCamera())
  }

  const openContext = (target: StageContextTarget) => {
    const bounds = stageRef.current?.screenSize() ?? {
      width: window.innerWidth,
      height: window.innerHeight,
    }
    setContext({ target, bounds })
  }

  const contextToken = context?.target.tokenId ? tokens[context.target.tokenId] : undefined
  const contextActions = context
    ? buildContextActions(contextToken, {
        isGm,
        selfMemberId,
        scene,
        tokens: tokenList,
        selectTokens,
        clearSelection,
        openSidebar: () => setSidebarOpen(true),
        setTool,
        fit: () => stageRef.current?.fit(),
      })
    : []

  return (
    <div className="table-screen">
      <div className="table-strip">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">
            ◆
          </span>
          <span className="brand-name">VTT</span>
          <span className="brand-system">{campaign.name}</span>
        </div>

        <div className="strip-center">
          <span className={`conn-dot conn-${status}`} aria-hidden="true" />
          <strong>{scene.name}</strong>
          <span className="muted small">{STATUS_LABEL[status]}</span>
        </div>

        <div className="row">
          {isGm ? (
            <>
              <Link href={`/campaigns/${campaign.id}`} className="btn btn-ghost btn-sm">
                Campaign
              </Link>
              <span className="member-chip gm-chip">GM</span>
            </>
          ) : (
            self && (
              <span className="member-chip" style={{ borderColor: self.color }}>
                <span className="member-dot" style={{ background: self.color }} />
                {self.displayName}
              </span>
            )
          )}
          <button
            type="button"
            className={`btn btn-ghost btn-sm${sidebarOpen ? ' active' : ''}`}
            onClick={() => setSidebarOpen((open) => !open)}
            aria-pressed={sidebarOpen}
            aria-label="Toggle table panel"
            data-testid="toggle-sidebar"
          >
            Panel
          </button>
        </div>
      </div>

      <div className="table-stage">
        <TableStage
          scene={scene}
          tokens={tokenList}
          selectedIds={selectedIds}
          isGm={isGm}
          selfMemberId={selfMemberId}
          memberToken={memberToken}
          tool={tool}
          onSelect={selectTokens}
          onContext={openContext}
          onMeasure={setMeasure}
          onMove={handleMove}
          onPreview={(id, x, y) => sendIntent('drag:preview', { id, x, y })}
          onReadout={handleReadout}
          onToolChange={setTool}
          onDeleteSelection={handleDeleteSelection}
          onStage={handleStage}
        />

        <Toolbar
          tool={tool}
          onTool={setTool}
          onFit={() => stageRef.current?.fit()}
          onZoomIn={() => stageRef.current?.zoomBy(1.2)}
          onZoomOut={() => stageRef.current?.zoomBy(1 / 1.2)}
          readout={readout}
          fps={fps}
          tokenCount={tokenList.length}
        />

        <MeasureHud measure={measure} active={tool === 'measure'} />

        {sidebarOpen && (
          <Sidebar
            scene={scene}
            tokens={tokenList}
            selectedIds={selectedIds}
            members={memberList}
            isGm={isGm}
            selfMemberId={selfMemberId}
            center={centerFor}
            onClose={() => setSidebarOpen(false)}
          />
        )}

        {tokenList.length === 0 && status === 'live' && (
          <div className="table-overlay">
            <p className="eyebrow">{isGm ? 'GM view' : 'Waiting'}</p>
            <h2>{isGm ? 'Place the first token' : 'The table is set'}</h2>
            <p className="muted">
              {isGm
                ? 'Add a token with the panel on the right, then drag it onto the map.'
                : 'The GM is preparing the scene. Tokens appear here as they are placed.'}
            </p>
          </div>
        )}

        {context && (
          <ContextMenu
            x={context.target.screen.x}
            y={context.target.screen.y}
            bounds={context.bounds}
            title={contextToken?.name ?? 'Map'}
            actions={contextActions}
            onClose={() => setContext(null)}
          />
        )}

        {problem && status !== 'ended' && (
          <div className="table-toast" role="status">
            <span>{problem}</span>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => noteProblem(null)}
              aria-label="Dismiss message"
            >
              ×
            </button>
          </div>
        )}

        {status === 'ended' && (
          <div className="table-ended">
            <p className="eyebrow">Table closed</p>
            <h2>{problem ?? 'This session has ended.'}</h2>
            <Link href="/" className="btn btn-primary">
              Back to the lobby
            </Link>
          </div>
        )}
      </div>

      <div className="table-status">
        <span className={`conn-dot conn-${status}`} aria-hidden="true" />
        <span>{STATUS_LABEL[status]}</span>
        <span className="sep" />
        <span>rev {rev}</span>
        <span className="sep" />
        <span>
          {tokenList.length} token{tokenList.length === 1 ? '' : 's'}
        </span>
        {selectedIds.length > 1 && (
          <>
            <span className="sep" />
            <span>{selectedIds.length} selected</span>
          </>
        )}
        {!isGm && !hostOnline && (
          <>
            <span className="sep" />
            <span className="status-warn">GM offline</span>
          </>
        )}
        <span className="spacer" />
        <Presence members={memberList} online={online} />
        <span className="sep" />
        <span>{sessionId}</span>
      </div>
    </div>
  )
}

/* ------------------------------- context menu ----------------------------- */

function buildContextActions(
  token: Token | undefined,
  options: {
    isGm: boolean
    selfMemberId: string | null
    scene: Scene
    tokens: Token[]
    selectTokens: (ids: string[]) => void
    clearSelection: () => void
    openSidebar: () => void
    setTool: (tool: Tool) => void
    fit: () => void
  },
): ContextAction[] {
  const {
    isGm,
    selfMemberId,
    scene,
    tokens,
    selectTokens,
    clearSelection,
    openSidebar,
    setTool,
    fit,
  } = options
  const maxZ = tokens.reduce((highest, entry) => Math.max(highest, entry.z), 0)
  const minZ = tokens.reduce((lowest, entry) => Math.min(lowest, entry.z), 0)

  if (!token) {
    return [
      { label: 'Fit map', hint: '0', onSelect: fit },
      { label: 'Measure from here', hint: 'M', onSelect: () => setTool('measure') },
      { label: 'Clear selection', hint: 'Esc', onSelect: clearSelection },
      ...(isGm ? [{ label: 'Grid calibration', onSelect: openSidebar }] : []),
    ]
  }

  const owned = token.ownerMemberId !== null && token.ownerMemberId === selfMemberId
  const patch = (value: TokenPatch) => sendIntent('token:update', { id: token.id, patch: value })

  const actions: ContextAction[] = [
    {
      label: 'Open details',
      onSelect: () => {
        selectTokens([token.id])
        openSidebar()
      },
    },
  ]

  if (isGm || (owned && !token.locked)) {
    actions.push({
      label: token.locked ? 'Unlock token' : 'Lock token',
      onSelect: () => patch({ locked: !token.locked }),
    })
  }
  if (isGm) {
    actions.push(
      { label: 'Bring to front', onSelect: () => patch({ z: maxZ + 1 }) },
      { label: 'Send to back', onSelect: () => patch({ z: minZ - 1 }) },
      {
        label: 'Duplicate',
        onSelect: () => {
          const {
            id: _id,
            sceneId: _sceneId,
            createdAt: _createdAt,
            updatedAt: _updatedAt,
            ...rest
          } = token
          sendIntent('token:add', {
            token: {
              ...rest,
              x: Math.min(scene.width, token.x + scene.gridSize / 2),
              y: Math.min(scene.height, token.y + scene.gridSize / 2),
              z: maxZ + 1,
            },
          })
        },
      },
      {
        label: 'Remove token',
        danger: true,
        onSelect: () => {
          sendIntent('token:remove', { id: token.id })
          clearSelection()
        },
      },
    )
  }

  return actions
}

function Presence({ members, online }: { members: Member[]; online: string[] }) {
  return (
    <span className="presence" aria-label="Players at the table">
      {members.map((member) => (
        <span
          key={member.id}
          className={`presence-dot${online.includes(member.id) ? ' online' : ''}`}
          style={{ background: member.color }}
          title={`${member.displayName}${online.includes(member.id) ? '' : ' (away)'}`}
        />
      ))}
    </span>
  )
}
