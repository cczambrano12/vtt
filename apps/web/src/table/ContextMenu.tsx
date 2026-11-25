import { useEffect, useRef, useState } from 'react'
import { t } from '../i18n'

export type ContextAction = {
  label: string
  hint?: string
  danger?: boolean
  disabled?: boolean
  onSelect: () => void
}

export type ContextMenuProps = {
  x: number
  y: number
  bounds: { width: number; height: number }
  title?: string
  actions: ContextAction[]
  onClose: () => void
}

const WIDTH = 216
const ITEM_HEIGHT = 34

export function ContextMenu({ x, y, bounds, title, actions, onClose }: ContextMenuProps) {
  const ref = useRef<HTMLDivElement | null>(null)
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  // Danger items take a second tap; the first one only arms them.
  const [armed, setArmed] = useState<string | null>(null)

  useEffect(() => {
    const onPointer = (event: PointerEvent) => {
      if (ref.current && event.target instanceof Node && ref.current.contains(event.target)) return
      closeRef.current()
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      closeRef.current()
    }

    // Defer the listener so the pointerdown that opened the menu does not
    // immediately close it again. Escape is captured on `window` so it closes
    // the menu before the stage's own key handler clears the selection.
    const timer = window.setTimeout(() => {
      window.addEventListener('pointerdown', onPointer)
      window.addEventListener('keydown', onKey, true)
    }, 0)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('pointerdown', onPointer)
      window.removeEventListener('keydown', onKey, true)
    }
  }, [])

  const height = actions.length * ITEM_HEIGHT + (title ? 30 : 12)
  const left = Math.max(8, Math.min(x, bounds.width - WIDTH - 8))
  const top = Math.max(8, Math.min(y, bounds.height - height - 8))

  return (
    <div
      ref={ref}
      className="context-menu"
      style={{ left, top, width: WIDTH }}
      role="menu"
      aria-label={title ?? t('context.tokenActions')}
      data-testid="context-menu"
    >
      {title && <p className="context-title">{title}</p>}
      {actions.map((action) => (
        <button
          key={action.label}
          type="button"
          role="menuitem"
          className={`context-item${action.danger ? ' danger' : ''}${
            armed === action.label ? ' armed' : ''
          }`}
          disabled={action.disabled}
          onClick={() => {
            if (action.danger && armed !== action.label) {
              setArmed(action.label)
              return
            }
            action.onSelect()
            closeRef.current()
          }}
        >
          <span>{armed === action.label ? t('common.confirm') : action.label}</span>
          {action.hint && armed !== action.label && (
            <span className="context-hint">{action.hint}</span>
          )}
        </button>
      ))}
    </div>
  )
}
