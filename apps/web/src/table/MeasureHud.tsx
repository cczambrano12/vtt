import { useT } from '../i18n'
import type { MeasureReadout } from './stage'

const BAND_FEET: Record<string, number | null> = { close: 5, near: 30, far: 60, out: null }

export function MeasureHud({
  measure,
  active,
}: {
  measure: MeasureReadout | null
  active: boolean
}) {
  const t = useT()
  if (!active && !measure) return null

  const band = (key: string) => {
    const label = t(`band.${key}` as 'band.close')
    const feet = BAND_FEET[key]
    return feet ? `${label} · ${t('common.ft', { n: feet })}` : label
  }

  return (
    <div className="measure-hud" role="status" aria-live="polite" data-testid="measure-hud">
      <span className="measure-eyebrow">{active ? t('measure.title') : t('measure.last')}</span>
      <strong data-testid="measure-readout">
        {measure
          ? `${t('common.ft', { n: measure.feet })} · ${band(measure.band)}`
          : t('measure.start')}
      </strong>
      <span className="muted small">
        {active ? t('measure.hintActive') : t('measure.hintIdle')}
      </span>
    </div>
  )
}
