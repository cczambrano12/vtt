import {
  feetToPixels,
  LIGHT_PRESETS,
  pixelsToFeet,
  type Light,
  type LightPreset,
  type Scene,
} from '@vtt/shared'
import { sendIntent } from '../app/socket'
import { ConfirmButton } from '../ui/common'
import { tKey, useT } from '../i18n'

export const RADII_FEET = [5, 10, 20, 30, 60, 90]
export const INTENSITIES = [0.25, 0.5, 0.75, 1]
export const COLORS = ['#ffb35c', '#ffe0a3', '#ffcf8a', '#d6e6ff', '#9fe6b0', '#c9a0ff', '#ff7a5c']

export type LightPanelProps = {
  scene: Scene
  preset: LightPreset
  onPreset: (preset: LightPreset) => void
  selected: Light | null
}

/**
 * The light tool's controls. Every setting is a chip, i.e. one intent per tap:
 * a slider would stream updates into the room's rate budget and is fiddly on
 * a tablet.
 */
export function LightPanel({ scene, preset, onPreset, selected }: LightPanelProps) {
  const t = useT()
  const grid = { type: scene.gridType, size: scene.gridSize }
  const save = (patch: Partial<Light>) => {
    if (!selected) return
    const { sceneId: _scene, createdAt: _created, ...rest } = selected
    sendIntent('light:save', { light: { ...rest, ...patch } })
  }
  const feet = selected ? pixelsToFeet(selected.radius, grid) : preset.feet

  return (
    <section className="sidebar-section" data-testid="light-panel">
      <p className="sidebar-title">{t('lights.title')}</p>
      <p className="sidebar-label">{t('lights.new')}</p>
      <div className="chip-row">
        {LIGHT_PRESETS.map((entry) => (
          <button
            key={entry.key}
            type="button"
            className={`chip${preset.key === entry.key ? ' active' : ''}`}
            onClick={() => onPreset(entry)}
            title={t('common.ft', { n: entry.feet })}
            data-testid={`light-preset-${entry.key}`}
          >
            <span className="token-swatch" style={{ background: entry.color }} />
            {tKey(`light.${entry.key}`, entry.label)}
          </button>
        ))}
      </div>

      {selected ? (
        <div className="wall-selected" data-testid="light-selected">
          <p className="small">
            {t('lights.selected')} · {t('common.ft', { n: feet })} ·{' '}
            {Math.round(selected.intensity * 100)}%{selected.enabled ? '' : ' · off'}
          </p>
          <p className="sidebar-label">{t('lights.radius')}</p>
          <div className="chip-row">
            {RADII_FEET.map((value) => (
              <button
                key={value}
                type="button"
                className={`chip${feet === value ? ' active' : ''}`}
                onClick={() => save({ radius: feetToPixels(value, grid) })}
                data-testid={`light-radius-${value}`}
              >
                {t('common.ft', { n: value })}
              </button>
            ))}
          </div>
          <p className="sidebar-label">{t('lights.colour')}</p>
          <div className="chip-row">
            {COLORS.map((color) => (
              <button
                key={color}
                type="button"
                className={`chip${selected.color.toLowerCase() === color ? ' active' : ''}`}
                onClick={() => save({ color })}
                aria-label={t('lights.colourOf', { color })}
              >
                <span className="token-swatch" style={{ background: color }} />
              </button>
            ))}
          </div>
          <p className="sidebar-label">{t('lights.brightness')}</p>
          <div className="chip-row">
            {INTENSITIES.map((value) => (
              <button
                key={value}
                type="button"
                className={`chip${Math.abs(selected.intensity - value) < 0.01 ? ' active' : ''}`}
                onClick={() => save({ intensity: value })}
              >
                {Math.round(value * 100)}%
              </button>
            ))}
          </div>
          <div className="row">
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => save({ enabled: !selected.enabled })}
              data-testid="light-toggle"
            >
              {selected.enabled ? t('lights.turnOff') : t('lights.turnOn')}
            </button>
            <ConfirmButton
              onConfirm={() => sendIntent('light:remove', { id: selected.id })}
              data-testid="light-delete"
            >
              {t('lights.delete')}
            </ConfirmButton>
          </div>
        </div>
      ) : (
        <p className="muted small">
          {t('lights.help', {
            preset: tKey(`light.${preset.key}`, preset.label),
            feet: preset.feet,
          })}
        </p>
      )}
    </section>
  )
}
