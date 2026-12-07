import { useQuery } from '@tanstack/react-query'
import {
  LIGHT_PRESETS,
  feetToPixels,
  hexCenter,
  inRings,
  worldToHex,
  type Fog,
  type LightPreset,
  type Member,
  type Scene,
  type SessionDetail,
  type Token,
  type TokenPatch,
  type Wall,
} from '@vtt/shared'
import { type CSSProperties, useEffect, useMemo, useRef, useState } from 'react'
import { getSession, loadMember, rememberScene } from '../app/api'
import { Link } from '../app/router'
import { connectTable, disconnectTable, requestRoll, sendIntent } from '../app/socket'
import { screenToWorld } from '../canvas/coords'
import { useTableStore, type ConnectionStatus } from '../store/table'
import { ContextMenu, type ContextAction } from '../table/ContextMenu'
import { installDebug } from '../table/debug'
import { MeasureHud } from '../table/MeasureHud'
import { LightingPanel, Sidebar } from '../table/Sidebar'
import { TableStage } from '../table/TableStage'
import { Toolbar } from '../table/Toolbar'
import { useDice } from '../dice/state'
import { DrawPanel } from '../table/DrawPanel'
import type { DrawEditorState } from '../table/draw/editor'
import { FogPanel } from '../table/FogPanel'
import { DiceButton } from '../table/DiceButton'
import { DiceCards } from '../table/DiceCards'
import { DiceTray } from '../table/DiceTray'
import { ChatPanel } from '../table/ChatPanel'
import { HandoutView, HandoutsPanel } from '../table/Handouts'
import { InitiativePanel } from '../table/InitiativePanel'
import { LightPanel } from '../table/LightPanel'
import { ScenesPanel } from '../table/ScenesPanel'
import { ShareBar, ShareView } from '../table/ShareBar'
import { WallPanel } from '../table/WallPanel'
import type { WallEditor, WallEditorState } from '../table/walls/editor'
import type {
  MeasureReadout,
  MoveIntent,
  StageContextTarget,
  StageReadout,
  TableStage as StageEngine,
  Tool,
} from '../table/stage'
import { Loading, LanguageSwitch } from '../ui/common'
import { t as tr, useT } from '../i18n'
import { gridSpecOf, type GridPreview } from '../table/layers/grid'
import { RulesPanel, useRulesIndex } from '../rules/RulesPanel'
import { useRules } from '../rules/store'

type Fallback = {
  campaign: { id: string; name: string }
  scene: Scene
}

export function Table({ sessionId }: { sessionId: string }) {
  const t = useT()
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
  if (gm.isPending) return <Loading label={t('app.openingTable')} />
  if (gm.isError) return <NoSeat />
  return <TableScreen sessionId={sessionId} fallback={fromDetail(gm.data)} />
}

function fromDetail(detail: SessionDetail): Fallback {
  return { campaign: detail.campaign, scene: detail.scene }
}

function NoSeat() {
  const t = useT()
  return (
    <div className="page narrow">
      <div className="hero">
        <span className="hero-mark" aria-hidden="true">
          ◆
        </span>
        <h1>{t('tbl.noSeat')}</h1>
        <p className="lede">{t('tbl.noSeatBody')}</p>
      </div>
      <Link href="/" className="btn">
        {t('app.notFound.back')}
      </Link>
    </div>
  )
}

const statusLabel = (status: ConnectionStatus) => tr(`status.${status}`)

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
  const t = useT()
  useTableConnection(sessionId, memberToken)

  const scene = useTableStore((state) => state.scene) ?? fallback.scene
  const campaign = fallback.campaign
  const tokens = useTableStore((state) => state.tokens)
  const walls = useTableStore((state) => state.walls)
  const lights = useTableStore((state) => state.lights)
  const drawing = useTableStore((state) => state.drawing)
  const fog = useTableStore((state) => state.fog)
  const rolls = useTableStore((state) => state.rolls)
  const chat = useTableStore((state) => state.chat)
  const sessionState = useTableStore((state) => state.sessionState)
  const combat = sessionState.combat
  const diceOpen = useDice((state) => state.trayOpen)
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
  const wallList = useMemo(() => Object.values(walls), [walls])
  const lightList = useMemo(() => Object.values(lights), [lights])
  const self = selfMemberId ? members[selfMemberId] : undefined

  const stageRef = useRef<StageEngine | null>(null)
  const debugCleanup = useRef<(() => void) | null>(null)

  const [tool, setTool] = useState<Tool>('select')
  const [measure, setMeasure] = useState<MeasureReadout | null>(null)
  const [readout, setReadout] = useState<StageReadout>({ scale: 1, cursor: null })
  const [fps, setFps] = useState(0)
  const [sidebarOpen, setSidebarOpen] = useState(true)
  const [rulesOpen, setRulesOpen] = useState(false)
  const rulesIndex = useRulesIndex({ campaignId: campaign.id, memberToken })
  const rulesWidth = useRules((state) => state.width)
  const [wallDebug, setWallDebug] = useState(false)
  const [playerPreview, setPlayerPreview] = useState(false)
  const [calibrating, setCalibrating] = useState(false)
  const [gridPreview, setGridPreview] = useState<GridPreview | null>(null)
  const [lightPreset, setLightPreset] = useState<LightPreset>(
    LIGHT_PRESETS.find((preset) => preset.key === 'torch') ?? LIGHT_PRESETS[0]!,
  )
  const [selectedLightId, setSelectedLightId] = useState<string | null>(null)
  const [wallState, setWallState] = useState<WallEditorState>({
    style: { kind: 'wall', blocksLight: true, blocksMove: true, secret: false },
    draftPoints: 0,
    selected: null,
    canUndo: false,
    canRedo: false,
  })

  const [drawState, setDrawState] = useState<DrawEditorState>({
    mode: 'carve',
    tool: 'square',
    radius: 1,
  })
  const [fogState, setFogState] = useState<DrawEditorState>({
    mode: 'carve',
    tool: 'circle',
    radius: 1,
  })

  // The wall tool's controls live in the panel; on a tablet that is the only
  // way to finish a stroke, so opening the tool opens the panel.
  useEffect(() => {
    if (tool !== 'select' && tool !== 'measure') setSidebarOpen(true)
  }, [tool])
  const [context, setContext] = useState<{
    target: StageContextTarget
    bounds: { width: number; height: number }
  } | null>(null)

  // The GM moved the table to another map: nothing open here is about it.
  useEffect(() => {
    setContext(null)
    setCalibrating(false)
  }, [scene.id])
  const liveScene = useTableStore((state) => state.scene)
  useEffect(() => {
    if (liveScene) rememberScene(sessionId, liveScene)
  }, [sessionId, liveScene])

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
    for (const move of moves) store.optimisticMove(move.id, move.x, move.y)
    // A group drag is one intent, so it lands as one patch on every screen.
    if (moves.length === 1 && moves[0]) sendIntent('token:move', moves[0])
    else sendIntent('token:moveMany', { moves })
  }

  const toggleDoor = (wall: Wall) => sendIntent('door:toggle', { id: wall.id, open: !wall.open })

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
  const contextWall = context?.target.wall ? walls[context.target.wall.wallId] : undefined
  const wallEditor = stageRef.current?.walls ?? null
  const contextActions = !context
    ? []
    : tool === 'wall' && isGm && wallEditor
      ? buildWallActions(context.target, contextWall, wallEditor, {
          toggleDoor,
          leaveTool: () => setTool('select'),
        })
      : buildContextActions(contextToken, {
          world: context.target.world,
          isGm,
          selfMemberId,
          scene,
          fog,
          tokens: tokenList,
          selectTokens,
          clearSelection,
          openSidebar: () => setSidebarOpen(true),
          calibrate: () => {
            setSidebarOpen(true)
            setCalibrating(true)
          },
          setTool,
          fit: () => stageRef.current?.fit(),
        })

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
          <span className="muted small">{statusLabel(status)}</span>
        </div>

        <div className="row">
          {isGm ? (
            <>
              <Link href={`/campaigns/${campaign.id}`} className="btn btn-ghost btn-sm">
                {t('tbl.campaign')}
              </Link>
              <span className="member-chip gm-chip">{t('tbl.gm')}</span>
            </>
          ) : (
            self && (
              <span className="member-chip" style={{ borderColor: self.color }}>
                <span className="member-dot" style={{ background: self.color }} />
                {self.displayName}
              </span>
            )
          )}
          <LanguageSwitch />
          {rulesIndex.data?.available && (
            <button
              type="button"
              className={`btn btn-ghost btn-sm${rulesOpen ? ' active' : ''}`}
              onClick={() => setRulesOpen((open) => !open)}
              aria-pressed={rulesOpen}
              title={t('rules.toggleTitle')}
              data-testid="toggle-rules"
            >
              {t('rules.toggle')}
            </button>
          )}
          <button
            type="button"
            className={`btn btn-ghost btn-sm${sidebarOpen ? ' active' : ''}`}
            onClick={() => setSidebarOpen((open) => !open)}
            aria-pressed={sidebarOpen}
            aria-label={t('tbl.togglePanel')}
            data-testid="toggle-sidebar"
          >
            {t('tbl.panel')}
          </button>
        </div>
      </div>

      <div
        className={`table-stage${rulesOpen ? ' rules-open' : ''}`}
        style={rulesOpen ? ({ '--rules-width': `${rulesWidth}px` } as CSSProperties) : undefined}
      >
        <TableStage
          scene={scene}
          tokens={tokenList}
          walls={wallList}
          lights={lightList}
          drawing={drawing}
          fog={fog}
          playerPreview={playerPreview}
          currentTurn={combat?.entries[combat.turn]?.tokenId ?? null}
          gridPreview={isGm ? gridPreview : null}
          wallDebug={wallDebug}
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
          onDoorToggle={(id, open) => sendIntent('door:toggle', { id, open })}
          onWallBatch={(batch) => sendIntent('walls:batch', batch)}
          onWallEditor={setWallState}
          onStroke={(stroke) => sendIntent('map:draw', stroke)}
          onDrawEditor={setDrawState}
          onDrawHistory={(step) => sendIntent(step === 'undo' ? 'map:undo' : 'map:redo', {})}
          onFogStroke={(stroke) => sendIntent('fog:draw', stroke)}
          onFogEditor={setFogState}
          onFogHistory={(step) => sendIntent(step === 'undo' ? 'fog:undo' : 'fog:redo', {})}
          onLightPlace={(world) =>
            sendIntent('light:save', {
              light: {
                x: world.x,
                y: world.y,
                radius: feetToPixels(lightPreset.feet, {
                  type: scene.gridType,
                  size: scene.gridSize,
                }),
                color: lightPreset.color,
                intensity: lightPreset.intensity,
                enabled: true,
              },
            })
          }
          onLightMove={(id, x, y) => {
            const light = lights[id]
            if (!light) return
            const { sceneId: _scene, createdAt: _created, ...rest } = light
            sendIntent('light:save', { light: { ...rest, x, y } })
          }}
          onLightSelect={setSelectedLightId}
          onLightRemove={(id) => sendIntent('light:remove', { id })}
          onPreviewChange={setPlayerPreview}
          onRollShortcut={() => useDice.getState().openForTyping()}
        />

        {rulesOpen && (
          <RulesPanel
            campaignId={campaign.id}
            memberToken={memberToken}
            variant="table"
            onClose={() => setRulesOpen(false)}
            onRollDice={(formula, label, table) => {
              // Same path as the tray (secret applies to the GM), and the tray
              // opens so the result is in view.
              requestRoll({ formula, label, table, secret: isGm && useDice.getState().secret })
              useDice.getState().setTray(true)
            }}
          />
        )}

        <Toolbar
          tool={tool}
          isGm={isGm}
          canDraw={isGm && scene.mapKind === 'drawn'}
          combatActive={combat !== null}
          onCombat={() =>
            sendIntent('combat:start', {
              tokenIds: selectedIds.length > 0 ? selectedIds : tokenList.map((token) => token.id),
            })
          }
          onTool={setTool}
          onFit={() => stageRef.current?.fit()}
          onZoomIn={() => stageRef.current?.zoomBy(1.2)}
          onZoomOut={() => stageRef.current?.zoomBy(1 / 1.2)}
          readout={readout}
          fps={fps}
          tokenCount={tokenList.length}
        />

        <MeasureHud measure={measure} active={tool === 'measure'} />

        {diceOpen && (
          <DiceTray
            isGm={isGm}
            self={self}
            members={members}
            rolls={rolls}
            onClose={() => useDice.getState().setTray(false)}
            besidePanel={sidebarOpen}
          />
        )}
        <DiceCards rolls={rolls} members={members} />
        <DiceButton
          open={diceOpen}
          besidePanel={sidebarOpen}
          onToggle={() => useDice.getState().setTray(!diceOpen)}
        />
        {combat && (
          <InitiativePanel
            combat={combat}
            tokens={tokens}
            isGm={isGm}
            selfMemberId={selfMemberId}
            selectedIds={selectedIds}
            flush={!sidebarOpen}
          />
        )}
        <HandoutView handout={sessionState.handout} memberToken={memberToken} isGm={isGm} />
        {isGm && <ShareBar members={members} />}
        <ShareView />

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
            online={online}
            chatPanel={
              <ChatPanel
                chat={chat}
                rolls={rolls}
                members={members}
                isGm={isGm}
                sessionId={sessionId}
              />
            }
            handoutsPanel={
              <>
                <ScenesPanel scene={scene} sessionId={sessionId} />
                <HandoutsPanel scene={scene} shown={sessionState.handout} />
              </>
            }
            calibrating={calibrating}
            onCalibrating={setCalibrating}
            onGridPreview={setGridPreview}
            lightingPanel={
              isGm ? (
                <LightingPanel scene={scene} preview={playerPreview} onPreview={setPlayerPreview} />
              ) : undefined
            }
            toolPanel={
              tool === 'draw' && isGm ? (
                <DrawPanel
                  editor={stageRef.current?.draw ?? null}
                  state={drawState}
                  drawing={drawing}
                />
              ) : tool === 'fog' && isGm ? (
                <FogPanel
                  editor={stageRef.current?.fog ?? null}
                  state={fogState}
                  scene={scene}
                  fog={fog}
                />
              ) : tool === 'light' && isGm ? (
                <LightPanel
                  scene={scene}
                  preset={lightPreset}
                  onPreset={setLightPreset}
                  selected={selectedLightId ? (lights[selectedLightId] ?? null) : null}
                />
              ) : tool === 'wall' && isGm ? (
                <WallPanel
                  editor={wallEditor}
                  state={wallState}
                  drawn={scene.mapKind === 'drawn'}
                  debug={wallDebug}
                  onDebug={setWallDebug}
                  onToggleDoor={toggleDoor}
                />
              ) : undefined
            }
          />
        )}

        {tokenList.length === 0 && status === 'live' && tool !== 'draw' && tool !== 'fog' && (
          <div className="table-overlay">
            <p className="eyebrow">{isGm ? t('tbl.gmView') : t('tbl.waiting')}</p>
            <h2>{isGm ? t('tbl.placeFirst') : t('tbl.isSet')}</h2>
            <p className="muted">{isGm ? t('tbl.placeFirstBody') : t('tbl.isSetBody')}</p>
          </div>
        )}

        {context && (
          <ContextMenu
            x={context.target.screen.x}
            y={context.target.screen.y}
            bounds={context.bounds}
            title={
              contextWall
                ? t(`wall.kind.${contextWall.kind}`)
                : (contextToken?.name ?? t('tbl.map'))
            }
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
              aria-label={t('tbl.dismiss')}
            >
              ×
            </button>
          </div>
        )}

        {status === 'ended' && (
          <div className="table-ended">
            <p className="eyebrow">{t('tbl.closed')}</p>
            <h2>{problem ?? t('tbl.sessionEnded')}</h2>
            <Link href="/" className="btn btn-primary">
              {t('app.notFound.back')}
            </Link>
          </div>
        )}
      </div>

      <div className="table-status">
        <span className={`conn-dot conn-${status}`} aria-hidden="true" />
        <span>{statusLabel(status)}</span>
        <span className="sep" />
        <span>rev {rev}</span>
        <span className="sep" />
        <span>{t('tbl.tokens', { n: tokenList.length })}</span>
        {selectedIds.length > 1 && (
          <>
            <span className="sep" />
            <span>{t('tbl.selected', { n: selectedIds.length })}</span>
          </>
        )}
        {!isGm && !hostOnline && (
          <>
            <span className="sep" />
            <span className="status-warn">{t('tbl.gmOffline')}</span>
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
    world: { x: number; y: number }
    isGm: boolean
    selfMemberId: string | null
    scene: Scene
    fog: Fog | null
    tokens: Token[]
    selectTokens: (ids: string[]) => void
    clearSelection: () => void
    openSidebar: () => void
    calibrate: () => void
    setTool: (tool: Tool) => void
    fit: () => void
  },
): ContextAction[] {
  const {
    world,
    isGm,
    selfMemberId,
    scene,
    fog,
    tokens,
    selectTokens,
    clearSelection,
    openSidebar,
    calibrate,
    setTool,
    fit,
  } = options
  const maxZ = tokens.reduce((highest, entry) => Math.max(highest, entry.z), 0)
  const minZ = tokens.reduce((lowest, entry) => Math.min(lowest, entry.z), 0)

  const hexAction = isGm ? revealHexAction(scene, fog, world) : null

  if (!token) {
    return [
      ...(hexAction ? [hexAction] : []),
      { label: tr('ctx.fit'), hint: '0', onSelect: fit },
      { label: tr('ctx.measure'), hint: 'M', onSelect: () => setTool('measure') },
      { label: tr('ctx.clear'), hint: 'Esc', onSelect: clearSelection },
      ...(isGm ? [{ label: tr('ctx.grid'), onSelect: calibrate }] : []),
    ]
  }

  const owned = token.ownerMemberId !== null && token.ownerMemberId === selfMemberId
  const patch = (value: TokenPatch) => sendIntent('token:update', { id: token.id, patch: value })

  const actions: ContextAction[] = [
    {
      label: tr('ctx.details'),
      onSelect: () => {
        selectTokens([token.id])
        openSidebar()
      },
    },
  ]

  if (isGm || (owned && !token.locked)) {
    actions.push({
      label: token.locked ? tr('ctx.unlock') : tr('ctx.lock'),
      onSelect: () => patch({ locked: !token.locked }),
    })
  }
  if (isGm) {
    actions.push(
      { label: tr('ctx.front'), onSelect: () => patch({ z: maxZ + 1 }) },
      { label: tr('ctx.back'), onSelect: () => patch({ z: minZ - 1 }) },
      {
        label: tr('ctx.duplicate'),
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
        label: tr('ctx.removeToken'),
        danger: true,
        onSelect: () => {
          sendIntent('token:remove', { id: token.id })
          clearSelection()
        },
      },
    )
  }
  if (hexAction) actions.push(hexAction)

  return actions
}

/** Reveal (or hide again) the hex cell under the pointer; hex grids only. */
function revealHexAction(
  scene: Scene,
  fog: Fog | null,
  world: { x: number; y: number },
): ContextAction | null {
  if (scene.gridType !== 'hex') return null
  if (world.x < 0 || world.y < 0 || world.x > scene.width || world.y > scene.height) return null
  const { col, row } = worldToHex(world, gridSpecOf(scene))
  const center = hexCenter(col, row, gridSpecOf(scene))
  // The eraser may have opened the cell instead.
  const revealed =
    scene.revealedHexes.some(([c, r]) => c === col && r === row) ||
    inRings(fog?.rings ?? [], center.x, center.y)
  return {
    label: tr(revealed ? 'ctx.hideHex' : 'ctx.revealHex'),
    onSelect: () => sendIntent('fog:hex', { col, row, revealed: !revealed }),
  }
}

function buildWallActions(
  target: StageContextTarget,
  wall: Wall | undefined,
  editor: WallEditor,
  options: { toggleDoor: (wall: Wall) => void; leaveTool: () => void },
): ContextAction[] {
  if (!wall || !target.wall) {
    return [
      ...(editor.draft && editor.draft.length >= 2
        ? [{ label: tr('ctx.finish'), hint: 'Enter', onSelect: () => editor.finish() }]
        : []),
      ...(editor.draft
        ? [{ label: tr('ctx.cancel'), hint: 'Esc', onSelect: () => editor.cancel() }]
        : []),
      {
        label: tr('ctx.undo'),
        hint: '⌘Z',
        disabled: !editor.state().canUndo,
        onSelect: () => editor.undo(),
      },
      {
        label: tr('ctx.redo'),
        hint: '⇧⌘Z',
        disabled: !editor.state().canRedo,
        onSelect: () => editor.redo(),
      },
      { label: tr('ctx.leaveWalls'), hint: 'W', onSelect: options.leaveTool },
    ]
  }

  const hit = target.wall
  const actions: ContextAction[] = []
  if (wall.kind === 'door' || wall.kind === 'window') {
    actions.push({
      label:
        wall.kind === 'door'
          ? tr(wall.open ? 'ctx.closeDoor' : 'ctx.openDoor')
          : tr(wall.open ? 'ctx.closeWindow' : 'ctx.openWindow'),
      onSelect: () => options.toggleDoor(wall),
    })
  }
  if (hit.type === 'segment') {
    actions.push({
      label: tr('ctx.addPoint'),
      onSelect: () => editor.insertVertex(wall.id, hit.index, hit.point),
    })
    actions.push({
      label: tr('ctx.deleteSegment'),
      danger: true,
      onSelect: () => editor.deleteSegment(wall.id, hit.index),
    })
  }
  if (hit.type === 'vertex') {
    const interior = hit.index > 0 && hit.index < wall.points.length - 1
    actions.push({
      label: tr('ctx.branch'),
      hint: '⇧',
      onSelect: () => editor.startDraft(hit.point),
    })
    actions.push({
      label: tr('ctx.removePoint'),
      disabled: wall.points.length <= 2,
      onSelect: () => editor.removeVertex(wall.id, hit.index),
    })
    actions.push({
      label: tr('ctx.split'),
      disabled: !interior,
      onSelect: () => editor.splitAt(wall.id, hit.index),
    })
  }
  const kinds: Wall['kind'][] = ['wall', 'door', 'window', 'oneWay']
  for (const kind of kinds) {
    if (kind === wall.kind) continue
    actions.push({
      label: tr(`ctx.make.${kind}`),
      onSelect: () => {
        editor.selectedId = wall.id
        editor.setStyle({ kind })
      },
    })
  }
  actions.push({
    label: tr('ctx.deleteStroke'),
    danger: true,
    onSelect: () => editor.deleteWall(wall.id),
  })
  return actions
}

function Presence({ members, online }: { members: Member[]; online: string[] }) {
  const t = useT()
  return (
    <span className="presence" aria-label={t('tbl.players')}>
      {members.map((member) => (
        <span
          key={member.id}
          className={`presence-dot${online.includes(member.id) ? ' online' : ''}`}
          style={{ background: member.color }}
          title={`${member.displayName}${online.includes(member.id) ? '' : t('tbl.away')}`}
        />
      ))}
    </span>
  )
}
