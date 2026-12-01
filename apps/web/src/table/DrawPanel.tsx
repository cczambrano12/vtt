import type { Drawing, DrawMode } from '@vtt/shared'
import { sendIntent } from '../app/socket'
import { useT } from '../i18n'
import { ConfirmButton } from '../ui/common'
import type { DrawEditor, DrawEditorState } from './draw/editor'

const MODES: DrawMode[] = ['carve', 'fill']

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

      <p className="muted small">{t('draw.help')}</p>

      {drawing && drawing.rings.length > 0 && (
        <ConfirmButton onConfirm={() => sendIntent('map:clear', {})} data-testid="draw-clear">
          {t('draw.clear')}
        </ConfirmButton>
      )}
    </section>
  )
}
