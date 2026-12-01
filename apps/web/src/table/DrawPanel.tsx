import { FEET_PER_CELL, type Drawing, type DrawMode } from '@vtt/shared'
import { sendIntent } from '../app/socket'
import { useT } from '../i18n'
import { ConfirmButton } from '../ui/common'
import { RADIUS, type DrawEditor, type DrawEditorState, type DrawTool } from './draw/editor'

const MODES: DrawMode[] = ['carve', 'fill']
const TOOLS: DrawTool[] = ['square', 'circle']

type StrokeControlsProps = {
  tool: 'draw' | 'fog'
  editor: DrawEditor | null
  state: DrawEditorState
  history: { canUndo: boolean; canRedo: boolean } | null
  onHistory: (step: 'undo' | 'redo') => void
}

/** Title, undo/redo, shape, mode and size: what every stroke tool has. */
export function StrokeControls({ tool, editor, state, history, onHistory }: StrokeControlsProps) {
  const t = useT()
  return (
    <>
      <div className="row">
        <p className="sidebar-title grow">{t(`${tool}.title`)}</p>
        <div className="row">
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            disabled={!history?.canUndo}
            onClick={() => onHistory('undo')}
            title={t('walls.undoTitle')}
            data-testid={`${tool}-undo`}
          >
            {t('ctx.undo')}
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            disabled={!history?.canRedo}
            onClick={() => onHistory('redo')}
            title={t('walls.redoTitle')}
            data-testid={`${tool}-redo`}
          >
            {t('ctx.redo')}
          </button>
        </div>
      </div>

      <div className="chip-row" role="radiogroup" aria-label={t('draw.tool')}>
        {TOOLS.map((shape) => (
          <button
            key={shape}
            type="button"
            role="radio"
            aria-checked={state.tool === shape}
            className={`chip${state.tool === shape ? ' active' : ''}`}
            data-testid={`${tool}-tool-${shape}`}
            onClick={() => editor?.setTool(shape)}
          >
            {t(`draw.tool.${shape}`)}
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
            title={t(`${tool}.hint.${mode}`)}
            data-testid={`${tool}-mode-${mode}`}
            onClick={() => editor?.setMode(mode)}
          >
            {t(`${tool}.mode.${mode}`)}
          </button>
        ))}
      </div>

      {state.tool === 'circle' && (
        <label className="range-field">
          <span className="row">
            <span className="grow">{t('draw.radius')}</span>
            <output data-testid={`${tool}-radius-value`}>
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
            data-testid={`${tool}-radius`}
          />
        </label>
      )}
    </>
  )
}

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
      <StrokeControls
        tool="draw"
        editor={editor}
        state={state}
        history={drawing}
        onHistory={(step) => sendIntent(step === 'undo' ? 'map:undo' : 'map:redo', {})}
      />

      <p className="muted small">{t(state.tool === 'circle' ? 'draw.helpCircle' : 'draw.help')}</p>

      {drawing && drawing.rings.length > 0 && (
        <ConfirmButton onConfirm={() => sendIntent('map:clear', {})} data-testid="draw-clear">
          {t('draw.clear')}
        </ConfirmButton>
      )}
    </section>
  )
}
