import { startShare, stopShare } from '../share/session'
import { canShareScreen, useShare } from '../share/state'
import type { StageReadout, Tool } from './stage'
import { useT } from '../i18n'

export type ToolbarProps = {
  tool: Tool
  isGm: boolean
  /** The GM, on a drawn scene. */
  canDraw: boolean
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
  canDraw,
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
  const t = useT()
  const hosting = useShare((state) => state.hosting)
  const shareSupported = canShareScreen()
  return (
    <div className="stage-toolbar" role="toolbar" aria-label={t('tool.map')}>
      <button
        type="button"
        className={`tool-btn${tool === 'select' ? ' active' : ''}`}
        aria-pressed={tool === 'select'}
        title={t('tool.select')}
        data-testid="tool-select"
        onClick={() => onTool('select')}
      >
        ✥
      </button>
      <button
        type="button"
        className={`tool-btn${tool === 'measure' ? ' active' : ''}`}
        aria-pressed={tool === 'measure'}
        title={t('tool.measure')}
        data-testid="tool-measure"
        onClick={() => onTool('measure')}
      >
        ⟷
      </button>
      {canDraw && (
        <button
          type="button"
          className={`tool-btn${tool === 'draw' ? ' active' : ''}`}
          aria-pressed={tool === 'draw'}
          title={t('tool.draw')}
          data-testid="tool-draw"
          onClick={() => onTool(tool === 'draw' ? 'select' : 'draw')}
        >
          ◧
        </button>
      )}
      {isGm && (
        <button
          type="button"
          className={`tool-btn${tool === 'wall' ? ' active' : ''}`}
          aria-pressed={tool === 'wall'}
          title={t('tool.walls')}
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
          title={t('tool.lights')}
          data-testid="tool-light"
          onClick={() => onTool(tool === 'light' ? 'select' : 'light')}
        >
          ☀
        </button>
      )}
      {isGm && (
        <button
          type="button"
          className={`tool-btn${tool === 'fog' ? ' active' : ''}`}
          aria-pressed={tool === 'fog'}
          title={t('tool.fog')}
          data-testid="tool-fog"
          onClick={() => onTool(tool === 'fog' ? 'select' : 'fog')}
        >
          ◐
        </button>
      )}
      {isGm && (
        <button
          type="button"
          className={`tool-btn${combatActive ? ' active' : ''}`}
          aria-pressed={combatActive}
          disabled={combatActive}
          title={combatActive ? t('tool.combatRunning') : t('tool.combatStart')}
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
                ? t('tool.shareStop')
                : t('tool.shareStart')
              : t('tool.shareUnsupported')
          }
          data-testid="tool-share"
          onClick={() => (hosting ? stopShare() : void startShare())}
        >
          ▣
        </button>
      )}
      <span className="tool-sep" />
      <button type="button" className="tool-btn" title={t('tool.zoomOut')} onClick={onZoomOut}>
        −
      </button>
      <span className="zoom-readout" data-testid="zoom-readout">
        {Math.round(readout.scale * 100)}%
      </span>
      <button type="button" className="tool-btn" title={t('tool.zoomIn')} onClick={onZoomIn}>
        +
      </button>
      <button
        type="button"
        className="tool-btn"
        title={t('tool.fit')}
        data-testid="tool-fit"
        onClick={onFit}
      >
        ⤢
      </button>
      <span className="tool-sep" />
      <span className="tool-meta">
        {t('tbl.tokens', { n: tokenCount })}
        {fps > 0 ? ` · ${Math.round(fps)} fps` : ''}
        {readout.cursor
          ? ` · ${Math.round(readout.cursor.x)}, ${Math.round(readout.cursor.y)}`
          : ''}
      </span>
    </div>
  )
}
