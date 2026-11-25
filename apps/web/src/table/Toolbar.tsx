import { startShare, stopShare } from '../share/session'
import { canShareScreen, useShare } from '../share/state'
import type { StageReadout, Tool } from './stage'

export type ToolbarProps = {
  tool: Tool
  isGm: boolean
  diceOpen: boolean
  onDice: () => void
  combatActive: boolean
  onCombat: () => void
  onTool: (tool: Tool) => void
  onFit: () => void
  onZoomIn: () => void
  onZoomOut: () => void
  readout: StageReadout
  fps: number
  tokenCount: number
}

export function Toolbar({
  tool,
  isGm,
  diceOpen,
  onDice,
  combatActive,
  onCombat,
  onTool,
  onFit,
  onZoomIn,
  onZoomOut,
  readout,
  fps,
  tokenCount,
}: ToolbarProps) {
  const hosting = useShare((state) => state.hosting)
  const shareSupported = canShareScreen()
  return (
    <div className="stage-toolbar" role="toolbar" aria-label="Map tools">
      <button
        type="button"
        className={`tool-btn${tool === 'select' ? ' active' : ''}`}
        aria-pressed={tool === 'select'}
        title="Select and move (V)"
        data-testid="tool-select"
        onClick={() => onTool('select')}
      >
        ✥
      </button>
      <button
        type="button"
        className={`tool-btn${tool === 'measure' ? ' active' : ''}`}
        aria-pressed={tool === 'measure'}
        title="Measure (M)"
        data-testid="tool-measure"
        onClick={() => onTool('measure')}
      >
        ⟷
      </button>
      {isGm && (
        <button
          type="button"
          className={`tool-btn${tool === 'wall' ? ' active' : ''}`}
          aria-pressed={tool === 'wall'}
          title="Draw walls and doors (W)"
          data-testid="tool-wall"
          onClick={() => onTool(tool === 'wall' ? 'select' : 'wall')}
        >
          ▤
        </button>
      )}
      {isGm && (
        <button
          type="button"
          className={`tool-btn${tool === 'light' ? ' active' : ''}`}
          aria-pressed={tool === 'light'}
          title="Place lights (I)"
          data-testid="tool-light"
          onClick={() => onTool(tool === 'light' ? 'select' : 'light')}
        >
          ☀
        </button>
      )}
      <button
        type="button"
        className={`tool-btn${diceOpen ? ' active' : ''}`}
        aria-pressed={diceOpen}
        title="Dice (R)"
        data-testid="tool-dice"
        onClick={onDice}
      >
        ⚄
      </button>
      {isGm && (
        <button
          type="button"
          className={`tool-btn${combatActive ? ' active' : ''}`}
          aria-pressed={combatActive}
          disabled={combatActive}
          title={
            combatActive ? 'Combat is running' : 'Start combat with the selected tokens (or all)'
          }
          data-testid="tool-combat"
          onClick={onCombat}
        >
          ⚔
        </button>
      )}
      {isGm && (
        <button
          type="button"
          className={`tool-btn${hosting ? ' active' : ''}`}
          aria-pressed={hosting}
          disabled={!shareSupported && !hosting}
          title={
            shareSupported
              ? hosting
                ? 'Stop sharing your screen'
                : 'Share your screen with the players'
              : 'Screen sharing needs a desktop browser'
          }
          data-testid="tool-share"
          onClick={() => (hosting ? stopShare() : void startShare())}
        >
          ▣
        </button>
      )}
      <span className="tool-sep" />
      <button type="button" className="tool-btn" title="Zoom out (-)" onClick={onZoomOut}>
        −
      </button>
      <span className="zoom-readout" data-testid="zoom-readout">
        {Math.round(readout.scale * 100)}%
      </span>
      <button type="button" className="tool-btn" title="Zoom in (+)" onClick={onZoomIn}>
        +
      </button>
      <button
        type="button"
        className="tool-btn"
        title="Fit the map (0)"
        data-testid="tool-fit"
        onClick={onFit}
      >
        ⤢
      </button>
      <span className="tool-sep" />
      <span className="tool-meta">
        {tokenCount} token{tokenCount === 1 ? '' : 's'}
        {fps > 0 ? ` · ${Math.round(fps)} fps` : ''}
        {readout.cursor
          ? ` · ${Math.round(readout.cursor.x)}, ${Math.round(readout.cursor.y)}`
          : ''}
      </span>
    </div>
  )
}
