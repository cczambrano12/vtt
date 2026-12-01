import { newId, type Fog, type Scene } from '@vtt/shared'
import { sendIntent } from '../app/socket'
import { useT } from '../i18n'
import { ConfirmButton } from '../ui/common'
import { StrokeControls } from './DrawPanel'
import type { DrawEditor, DrawEditorState } from './draw/editor'

export type FogPanelProps = {
  editor: DrawEditor | null
  state: DrawEditorState
  scene: Scene
  fog: Fog | null
}

/** The darkness eraser's controls; like the drawing's, its history is the server's. */
export function FogPanel({ editor, state, scene, fog }: FogPanelProps) {
  const t = useT()
  const erased = (fog?.rings.length ?? 0) > 0 || scene.revealedHexes.length > 0
  const eraseAll = () =>
    sendIntent('fog:draw', {
      requestId: newId('req'),
      mode: 'carve',
      shape: { type: 'rect', x: 0, y: 0, w: scene.width, h: scene.height },
    })
  return (
    <section className="sidebar-section" data-testid="fog-panel">
      <StrokeControls
        tool="fog"
        editor={editor}
        state={state}
        history={fog}
        onHistory={(step) => sendIntent(step === 'undo' ? 'fog:undo' : 'fog:redo', {})}
      />

      {scene.ambientLight >= 0.999 && <p className="small">{t('fog.daylight')}</p>}
      <p className="muted small">{t('fog.help')}</p>

      <ConfirmButton onConfirm={eraseAll} data-testid="fog-erase-all">
        {t('fog.eraseAll')}
      </ConfirmButton>
      {erased && (
        <ConfirmButton onConfirm={() => sendIntent('fog:clear', {})} data-testid="fog-clear">
          {t('fog.clear')}
        </ConfirmButton>
      )}
    </section>
  )
}
