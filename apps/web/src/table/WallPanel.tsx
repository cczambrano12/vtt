import type { Wall } from '@vtt/shared'
import { ConfirmButton } from '../ui/common'
import type { WallEditor, WallEditorState, WallKind } from './walls/editor'
import { useT } from '../i18n'

const KINDS: { kind: WallKind }[] = [
  { kind: 'wall' },
  { kind: 'door' },
  { kind: 'window' },
  { kind: 'oneWay' },
]

export type WallPanelProps = {
  editor: WallEditor | null
  state: WallEditorState
  /** The scene is a drawn map, whose own walls cannot be edited here. */
  drawn: boolean
  debug: boolean
  onDebug: (on: boolean) => void
  onToggleDoor: (wall: Wall) => void
}

/**
 * Controls for the wall tool. Everything here is also reachable from the
 * keyboard or the context menu; the panel is what makes it work on a tablet,
 * where there is no Enter key and no right-click.
 */
export function WallPanel({ editor, state, drawn, debug, onDebug, onToggleDoor }: WallPanelProps) {
  const t = useT()
  const selected = state.selected
  const style = selected ?? state.style

  return (
    <section className="sidebar-section wall-panel" data-testid="wall-panel">
      <div className="row">
        <p className="sidebar-title grow">{t('walls.title')}</p>
        <div className="row">
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            disabled={!state.canUndo}
            onClick={() => editor?.undo()}
            title={t('walls.undoTitle')}
            data-testid="wall-undo"
          >
            {t('ctx.undo')}
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            disabled={!state.canRedo}
            onClick={() => editor?.redo()}
            title={t('walls.redoTitle')}
            data-testid="wall-redo"
          >
            {t('ctx.redo')}
          </button>
        </div>
      </div>

      <div className="chip-row" role="radiogroup" aria-label={t('walls.kind')}>
        {KINDS.map((entry) => (
          <button
            key={entry.kind}
            type="button"
            role="radio"
            aria-checked={style.kind === entry.kind}
            className={`chip${style.kind === entry.kind ? ' active' : ''}`}
            title={t(`walls.hint.${entry.kind}`)}
            data-testid={`wall-kind-${entry.kind}`}
            onClick={() => editor?.setStyle({ kind: entry.kind })}
          >
            {t(`walls.chip.${entry.kind}`)}
          </button>
        ))}
      </div>

      <label className="check">
        <input
          type="checkbox"
          checked={style.blocksLight}
          onChange={(event) => editor?.setStyle({ blocksLight: event.target.checked })}
        />
        {t('walls.blocksLight')}
      </label>
      <label className="check">
        <input
          type="checkbox"
          checked={style.blocksMove}
          onChange={(event) => editor?.setStyle({ blocksMove: event.target.checked })}
        />
        {t('walls.blocksMove')}
      </label>
      {style.kind === 'door' && (
        <label className="check" title={t('walls.secretHint')}>
          <input
            type="checkbox"
            checked={style.secret}
            onChange={(event) => editor?.setStyle({ secret: event.target.checked })}
            data-testid="wall-secret"
          />
          {t('walls.secret')}
        </label>
      )}

      {state.draftPoints > 0 && (
        <div className="row">
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={state.draftPoints < 2}
            onClick={() => editor?.finish()}
            data-testid="wall-finish"
          >
            {t('ctx.finish')}
          </button>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => editor?.cancel()}>
            {t('common.cancel')}
          </button>
          <span className="muted small">{t('walls.points', { n: state.draftPoints })}</span>
        </div>
      )}

      {selected && (
        <div className="wall-selected" data-testid="wall-selected">
          <p className="small">
            {t('walls.selected', {
              kind: t(`wall.kind.${selected.kind}`).toLowerCase(),
              n: selected.points.length,
            })}
            {selected.kind === 'door'
              ? ` · ${selected.open ? t('walls.open') : t('walls.closed')}`
              : ''}
            {selected.secret ? ` · ${t('walls.secretTag')}` : ''}
          </p>
          <div className="row">
            {(selected.kind === 'door' || selected.kind === 'window') && (
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => onToggleDoor(selected)}
                data-testid="wall-toggle-door"
              >
                {selected.open ? t('walls.closeBtn') : t('walls.openBtn')}
              </button>
            )}
            <ConfirmButton
              onConfirm={() => editor?.deleteWall(selected.id)}
              data-testid="wall-delete"
            >
              {t('ctx.deleteStroke')}
            </ConfirmButton>
          </div>
        </div>
      )}

      <label className="check">
        <input
          type="checkbox"
          checked={debug}
          onChange={(event) => onDebug(event.target.checked)}
        />
        {t('walls.debug')}
      </label>

      {drawn && <p className="muted small">{t('walls.drawnHelp')}</p>}
      <p className="muted small">{t('walls.help')}</p>
    </section>
  )
}
