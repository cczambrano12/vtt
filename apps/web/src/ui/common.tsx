import { useEffect, useState, type ReactNode } from 'react'
import { ApiError } from '../app/api'

export function errorMessage(error: unknown): string {
  if (error instanceof ApiError) return error.message
  if (error instanceof Error) return error.message
  return 'Something went wrong.'
}

export function ErrorNote({ error }: { error: unknown }) {
  if (!error) return null
  return (
    <p className="note note-bad" role="alert">
      {errorMessage(error)}
    </p>
  )
}

export function Loading({ label = 'Loading…' }: { label?: string }) {
  return <div className="loading">{label}</div>
}

export function CopyButton({ value, label = 'Copy link' }: { value: string; label?: string }) {
  const [copied, setCopied] = useState(false)

  return (
    <button
      type="button"
      className="btn btn-ghost btn-sm"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value)
          setCopied(true)
          setTimeout(() => setCopied(false), 1600)
        } catch {
          window.prompt('Copy this link', value)
        }
      }}
    >
      {copied ? 'Copied ✓' : label}
    </button>
  )
}

export function formatDateTime(at: number): string {
  return new Date(at).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

export function timeLeft(at: number): string {
  const ms = at - Date.now()
  if (ms <= 0) return 'expired'
  const totalMinutes = Math.ceil(ms / 60_000)
  const hours = Math.floor(totalMinutes / 60)
  const minutes = totalMinutes % 60
  return hours > 0 ? `${hours}h ${minutes}m` : `${minutes}m`
}

export function Field({
  label,
  hint,
  children,
}: {
  label: string
  hint?: string
  children: ReactNode
}) {
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      {children}
      {hint && <span className="field-hint">{hint}</span>}
    </label>
  )
}

/**
 * Destructive actions take two taps (doc 06 §3): the first arms the button,
 * the second runs it. It disarms itself after a few seconds.
 */
export function ConfirmButton({
  onConfirm,
  children,
  confirmLabel = 'Tap again to confirm',
  className = 'btn btn-danger btn-sm',
  ...rest
}: {
  onConfirm: () => void
  children: ReactNode
  confirmLabel?: string
  className?: string
  'data-testid'?: string
}) {
  const [armed, setArmed] = useState(false)

  useEffect(() => {
    if (!armed) return
    const timer = window.setTimeout(() => setArmed(false), 3000)
    return () => window.clearTimeout(timer)
  }, [armed])

  return (
    <button
      type="button"
      className={`${className}${armed ? ' armed' : ''}`}
      aria-live="polite"
      onClick={() => {
        if (!armed) {
          setArmed(true)
          return
        }
        setArmed(false)
        onConfirm()
      }}
      {...rest}
    >
      {armed ? confirmLabel : children}
    </button>
  )
}
