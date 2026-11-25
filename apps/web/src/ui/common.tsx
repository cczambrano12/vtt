import { useEffect, useState, type ReactNode } from 'react'
import { ApiError } from '../app/api'
import { LANGUAGES, localeTag, t, useLanguageStore, useT, type Language } from '../i18n'
import { localizeServerMessage } from '../i18n/localize'

export function errorMessage(error: unknown): string {
  if (error instanceof ApiError) return localizeServerMessage(error.message, error.code)
  if (error instanceof Error) return localizeServerMessage(error.message)
  return t('common.somethingWrong')
}

export function ErrorNote({ error }: { error: unknown }) {
  useT() // re-render on a language change
  if (!error) return null
  return (
    <p className="note note-bad" role="alert">
      {errorMessage(error)}
    </p>
  )
}

export function Loading({ label }: { label?: string }) {
  const t = useT()
  return <div className="loading">{label ?? t('common.loading')}</div>
}

export function CopyButton({ value, label }: { value: string; label?: string }) {
  const t = useT()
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
          window.prompt(t('common.copyPrompt'), value)
        }
      }}
    >
      {copied ? t('common.copied') : (label ?? t('common.copyLink'))}
    </button>
  )
}

export function formatDateTime(at: number): string {
  return new Date(at).toLocaleString(localeTag(), {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

export function timeLeft(at: number): string {
  const ms = at - Date.now()
  if (ms <= 0) return t('common.expired')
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
  confirmLabel,
  className = 'btn btn-danger btn-sm',
  ...rest
}: {
  onConfirm: () => void
  children: ReactNode
  confirmLabel?: string
  className?: string
  'data-testid'?: string
}) {
  const t = useT()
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
      {armed ? (confirmLabel ?? t('common.confirm')) : children}
    </button>
  )
}

/** ES | EN: the app speaks Spanish by default; the choice is kept on this device. */
export function LanguageSwitch({ className = '' }: { className?: string }) {
  const t = useT()
  const language = useLanguageStore((state) => state.language)
  const setLanguage = useLanguageStore((state) => state.setLanguage)
  return (
    <div
      className={`lang-switch ${className}`}
      role="group"
      aria-label={t('lang.switch')}
      data-testid="language-switch"
    >
      {LANGUAGES.map((code: Language) => (
        <button
          key={code}
          type="button"
          className={code === language ? 'active' : ''}
          aria-pressed={code === language}
          title={t(`lang.${code}`)}
          onClick={() => setLanguage(code)}
          data-testid={`language-${code}`}
        >
          {code.toUpperCase()}
        </button>
      ))}
    </div>
  )
}
