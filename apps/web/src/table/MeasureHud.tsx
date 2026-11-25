import type { MeasureReadout } from './stage'

const BAND_NOTE: Record<string, string> = {
  close: 'close · 5 ft',
  near: 'near · 30 ft',
  far: 'far · 60 ft',
  out: 'out of range',
}

export function MeasureHud({
  measure,
  active,
}: {
  measure: MeasureReadout | null
  active: boolean
}) {
  if (!active && !measure) return null

  return (
    <div className="measure-hud" role="status" aria-live="polite" data-testid="measure-hud">
      <span className="measure-eyebrow">{active ? 'Measure' : 'Last measure'}</span>
      <strong data-testid="measure-readout">
        {measure
          ? `${measure.feet} ft · ${BAND_NOTE[measure.band] ?? measure.band}`
          : 'Drag from a square'}
      </strong>
      <span className="muted small">
        {active ? 'Drag on the map · Esc to clear' : 'M to measure again · Esc to clear'}
      </span>
    </div>
  )
}
