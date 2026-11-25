import { useT } from '../i18n'
import { D20Icon } from '../ui/D20Icon'

/**
 * The dice live in the bottom-right corner of the map, within thumb reach on
 * a tablet: the control every player uses most. It sits beside the panel
 * when the panel is open, and the combat tracker stacks above it.
 */
export function DiceButton({
  open,
  besidePanel,
  onToggle,
}: {
  open: boolean
  besidePanel: boolean
  onToggle: () => void
}) {
  const t = useT()
  return (
    <button
      type="button"
      className={`dice-fab${open ? ' active' : ''}${besidePanel ? ' beside-panel' : ''}`}
      aria-pressed={open}
      aria-label={t('dice.title')}
      title={t('tool.dice')}
      data-testid="tool-dice"
      onClick={onToggle}
    >
      <D20Icon size={36} />
    </button>
  )
}
