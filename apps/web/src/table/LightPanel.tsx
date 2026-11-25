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

const RADII_FEET = [5, 10, 20, 30, 60, 90]
const INTENSITIES = [0.25, 0.5, 0.75, 1]
const COLORS = ['#ffb35c', '#ffe0a3', '#ffcf8a', '#d6e6ff', '#9fe6b0', '#c9a0ff', '#ff7a5c']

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
  const grid = { type: scene.gridType, size: scene.gridSize }
  const save = (patch: Partial<Light>) => {
    if (!selected) return
    const { sceneId: _scene, createdAt: _created, ...rest } = selected
    sendIntent('light:save', { light: { ...rest, ...patch } })
  }
  const feet = selected ? pixelsToFeet(selected.radius, grid) : preset.feet

  return (
    <section className="sidebar-section" data-testid="light-panel">
      <p className="sidebar-title">Lights</p>
      <p className="sidebar-label">New light</p>
      <div className="chip-row">
        {LIGHT_PRESETS.map((entry) => (
          <button
            key={entry.key}
            type="button"
            className={`chip${preset.key === entry.key ? ' active' : ''}`}
            onClick={() => onPreset(entry)}
            title={`${entry.feet} ft`}
            data-testid={`light-preset-${entry.key}`}
          >
            <span className="token-swatch" style={{ background: entry.color }} />
            {entry.label}
          </button>
        ))}
      </div>

      {selected ? (
        <div className="wall-selected" data-testid="light-selected">
          <p className="small">
            Selected light · {feet} ft · {Math.round(selected.intensity * 100)}%
            {selected.enabled ? '' : ' · off'}
          </p>
          <p className="sidebar-label">Radius</p>
          <div className="chip-row">
            {RADII_FEET.map((value) => (
              <button
                key={value}
                type="button"
                className={`chip${feet === value ? ' active' : ''}`}
                onClick={() => save({ radius: feetToPixels(value, grid) })}
                data-testid={`light-radius-${value}`}
              >
                {value} ft
              </button>
            ))}
          </div>
          <p className="sidebar-label">Colour</p>
          <div className="chip-row">
            {COLORS.map((color) => (
              <button
                key={color}
                type="button"
                className={`chip${selected.color.toLowerCase() === color ? ' active' : ''}`}
                onClick={() => save({ color })}
                aria-label={`Colour ${color}`}
              >
                <span className="token-swatch" style={{ background: color }} />
              </button>
            ))}
          </div>
          <p className="sidebar-label">Brightness</p>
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
              {selected.enabled ? 'Turn off' : 'Turn on'}
            </button>
            <ConfirmButton
              onConfirm={() => sendIntent('light:remove', { id: selected.id })}
              data-testid="light-delete"
            >
              Delete light
            </ConfirmButton>
          </div>
        </div>
      ) : (
        <p className="muted small">
          Tap the map to place a {preset.label.toLowerCase()} ({preset.feet} ft); it snaps to the
          cell centre (hold Alt for free placement). Tap a light to edit it, drag it to move it.
        </p>
      )}
    </section>
  )
}
