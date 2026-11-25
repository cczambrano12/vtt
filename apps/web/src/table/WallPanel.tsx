import type { Wall } from '@vtt/shared'
import { ConfirmButton } from '../ui/common'
import type { WallEditor, WallEditorState, WallKind } from './walls/editor'

const KINDS: { kind: WallKind; label: string; hint: string }[] = [
  { kind: 'wall', label: 'Wall', hint: 'Blocks light and movement' },
  { kind: 'door', label: 'Door', hint: 'Opens and closes; blocks while closed' },
  { kind: 'window', label: 'Window', hint: 'Lets light through, blocks movement' },
  { kind: 'oneWay', label: 'One-way', hint: 'Blocks light from one side (Phase 5)' },
]

export type WallPanelProps = {
  editor: WallEditor | null
  state: WallEditorState
  debug: boolean
  onDebug: (on: boolean) => void
  onToggleDoor: (wall: Wall) => void
}

/**
 * Controls for the wall tool. Everything here is also reachable from the
 * keyboard or the context menu; the panel is what makes it work on a tablet,
 * where there is no Enter key and no right-click.
 */
export function WallPanel({ editor, state, debug, onDebug, onToggleDoor }: WallPanelProps) {
  const selected = state.selected
  const style = selected ?? state.style

  return (
    <section className="sidebar-section wall-panel" data-testid="wall-panel">
      <div className="row">
        <p className="sidebar-title grow">Walls</p>
        <div className="row">
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            disabled={!state.canUndo}
            onClick={() => editor?.undo()}
            title="Undo (Ctrl/⌘ Z)"
            data-testid="wall-undo"
          >
            Undo
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            disabled={!state.canRedo}
            onClick={() => editor?.redo()}
            title="Redo (Ctrl/⌘ ⇧ Z)"
            data-testid="wall-redo"
          >
            Redo
          </button>
        </div>
      </div>

      <div className="chip-row" role="radiogroup" aria-label="Wall kind">
        {KINDS.map((entry) => (
          <button
            key={entry.kind}
            type="button"
            role="radio"
            aria-checked={style.kind === entry.kind}
            className={`chip${style.kind === entry.kind ? ' active' : ''}`}
            title={entry.hint}
            data-testid={`wall-kind-${entry.kind}`}
            onClick={() => editor?.setStyle({ kind: entry.kind })}
          >
            {entry.label}
          </button>
        ))}
      </div>

      <label className="check">
        <input
          type="checkbox"
          checked={style.blocksLight}
          onChange={(event) => editor?.setStyle({ blocksLight: event.target.checked })}
        />
        Blocks light
      </label>
      <label className="check">
        <input
          type="checkbox"
          checked={style.blocksMove}
          onChange={(event) => editor?.setStyle({ blocksMove: event.target.checked })}
        />
        Blocks movement
      </label>

      {state.draftPoints > 0 && (
        <div className="row">
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={state.draftPoints < 2}
            onClick={() => editor?.finish()}
            data-testid="wall-finish"
          >
            Finish stroke
          </button>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => editor?.cancel()}>
            Cancel
          </button>
          <span className="muted small">{state.draftPoints} pts</span>
        </div>
      )}

      {selected && (
        <div className="wall-selected" data-testid="wall-selected">
          <p className="small">
            Selected {selected.kind === 'oneWay' ? 'one-way wall' : selected.kind} ·{' '}
            {selected.points.length} points
            {selected.kind === 'door' ? ` · ${selected.open ? 'open' : 'closed'}` : ''}
          </p>
          <div className="row">
            {(selected.kind === 'door' || selected.kind === 'window') && (
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => onToggleDoor(selected)}
                data-testid="wall-toggle-door"
              >
                {selected.open ? 'Close' : 'Open'}
              </button>
            )}
            <ConfirmButton
              onConfirm={() => editor?.deleteWall(selected.id)}
              data-testid="wall-delete"
            >
              Delete stroke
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
        Show segments and normals
      </label>

      <p className="muted small">
        Tap to place points; double-tap, Enter or Finish ends the stroke. Tap the first point to
        close a room. Points snap to the grid and to existing walls (hold Alt for free placement).
        Tap a wall to select it, drag its handles to edit, tap a + to add a point. Long-press or
        right-click a wall for more.
      </p>
    </section>
  )
}
