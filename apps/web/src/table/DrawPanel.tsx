import { FEET_PER_CELL, type Drawing, type DrawMode } from '@vtt/shared'
import { sendIntent } from '../app/socket'
import { useT } from '../i18n'
import { ConfirmButton } from '../ui/common'
import { RADIUS, type DrawEditor, type DrawEditorState, type DrawTool } from './draw/editor'

const MODES: DrawMode[] = ['carve', 'fill']
const TOOLS: DrawTool[] = ['square', 'circle']

export type DrawPanelProps = {
  editor: DrawEditor | null
  state: DrawEditorState
  drawing: Drawing | null
}

/** The drawing tool's controls; undo and redo are the server's (they cover walls too). */
export function DrawPanel({ editor, state, drawing }: DrawPanelProps) {
  const t = useT()
  return (
    <section className="sidebar-section" data-testid="draw-panel">
      <div className="row">
        <p className="sidebar-title grow">{t('draw.title')}</p>
        <div className="row">
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            disabled={!drawing?.canUndo}
            onClick={() => sendIntent('map:undo', {})}
            title={t('walls.undoTitle')}
            data-testid="draw-undo"
          >
            {t('ctx.undo')}
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            disabled={!drawing?.canRedo}
            onClick={() => sendIntent('map:redo', {})}
            title={t('walls.redoTitle')}
            data-testid="draw-redo"
          >
            {t('ctx.redo')}
          </button>
        </div>
      </div>

      <div className="chip-row" role="radiogroup" aria-label={t('draw.tool')}>
        {TOOLS.map((tool) => (
          <button
            key={tool}
            type="button"
            role="radio"
            aria-checked={state.tool === tool}
            className={`chip${state.tool === tool ? ' active' : ''}`}
            data-testid={`draw-tool-${tool}`}
            onClick={() => editor?.setTool(tool)}
          >
            {t(`draw.tool.${tool}`)}
          </button>
        ))}
      </div>

      <div className="chip-row" role="radiogroup" aria-label={t('draw.mode')}>
        {MODES.map((mode) => (
          <button
            key={mode}
            type="button"
            role="radio"
            aria-checked={state.mode === mode}
            className={`chip${state.mode === mode ? ' active' : ''}`}
            title={t(`draw.hint.${mode}`)}
            data-testid={`draw-mode-${mode}`}
            onClick={() => editor?.setMode(mode)}
          >
            {t(`draw.mode.${mode}`)}
          </button>
        ))}
      </div>

      {state.tool === 'circle' && (
        <label className="range-field">
          <span className="row">
            <span className="grow">{t('draw.radius')}</span>
            <output data-testid="draw-radius-value">
              {t('draw.radiusValue', {
                cells: state.radius,
                ft: Math.round(state.radius * FEET_PER_CELL * 100) / 100,
              })}
            </output>
          </span>
          <input
            type="range"
            min={RADIUS.min}
            max={RADIUS.max}
            step={RADIUS.step}
            value={state.radius}
            onChange={(event) => editor?.setRadius(Number(event.target.value))}
            data-testid="draw-radius"
          />
        </label>
      )}

      <p className="muted small">{t(state.tool === 'circle' ? 'draw.helpCircle' : 'draw.help')}</p>

      {drawing && drawing.rings.length > 0 && (
        <ConfirmButton onConfirm={() => sendIntent('map:clear', {})} data-testid="draw-clear">
          {t('draw.clear')}
        </ConfirmButton>
      )}
    </section>
  )
}
