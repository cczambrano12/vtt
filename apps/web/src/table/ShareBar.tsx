import type { Member } from '@vtt/shared'
import { useEffect, useRef } from 'react'
import { setSharePaused, stopShare } from '../share/session'
import { useShare } from '../share/state'
import { useT } from '../i18n'

/**
 * The GM's share controls while sending: who is connected, pause, stop. A
 * viewer whose connection failed is named with the fallback advice, so the GM
 * knows to send the map as an image instead.
 */
export function ShareBar({ members }: { members: Record<string, Member> }) {
  const t = useT()
  const hosting = useShare((state) => state.hosting)
  const paused = useShare((state) => state.paused)
  const peers = useShare((state) => state.peers)
  const hostError = useShare((state) => state.hostError)

  if (!hosting) {
    return hostError ? (
      <div className="share-bar share-bar-error" role="alert">
        {hostError}
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          onClick={() => useShare.getState().set({ hostError: null })}
          aria-label={t('share.dismiss')}
        >
          ×
        </button>
      </div>
    ) : null
  }

  const entries = Object.values(peers)
  const connected = entries.filter((peer) => peer.status === 'connected').length
  const connecting = entries.filter((peer) => peer.status === 'connecting').length
  const failed = entries.filter((peer) => peer.status === 'failed')

  return (
    <div className="share-bar" role="status" data-testid="share-bar">
      <span className={`share-dot${paused ? ' paused' : ''}`} aria-hidden="true" />
      <strong>{paused ? t('share.paused') : t('share.sharing')}</strong>
      <span className="muted small" data-testid="share-count">
        {t('share.watching', { n: connected })}
        {connecting > 0 ? t('share.connecting', { n: connecting }) : ''}
      </span>
      <button
        type="button"
        className="btn btn-sm"
        onClick={() => void setSharePaused(!paused)}
        data-testid="share-pause"
      >
        {paused ? t('share.resume') : t('share.pause')}
      </button>
      <button
        type="button"
        className="btn btn-danger btn-sm"
        onClick={() => stopShare()}
        data-testid="share-stop"
      >
        {t('share.stop')}
      </button>
      {failed.length > 0 && (
        <span className="share-warn small">
          {t('share.blocked', {
            names: failed
              .map((peer) => members[peer.memberId]?.displayName ?? t('share.aPlayer'))
              .join(', '),
          })}
        </span>
      )}
    </div>
  )
}

/**
 * The viewer's window onto the GM's screen. Hidden → a small pill to bring it
 * back; small or large; the fallback message when the connection fails.
 */
export function ShareView() {
  const t = useT()
  const active = useShare((state) => state.active)
  const hosting = useShare((state) => state.hosting)
  const viewer = useShare((state) => state.viewer)
  const stream = useShare((state) => state.stream)
  const hidden = useShare((state) => state.hidden)
  const large = useShare((state) => state.large)
  const video = useRef<HTMLVideoElement | null>(null)

  useEffect(() => {
    if (video.current && video.current.srcObject !== stream) video.current.srcObject = stream
  }, [stream, hidden])

  if (!active || hosting) return null
  const set = useShare.getState().set

  if (hidden) {
    return (
      <button
        type="button"
        className="share-pill"
        onClick={() => set({ hidden: false })}
        data-testid="share-show"
      >
        {t('share.showGm')}
      </button>
    )
  }

  return (
    <section
      className={`share-view${large ? ' large' : ''}`}
      aria-label={t('share.viewLabel')}
      data-testid="share-view"
      data-status={viewer}
    >
      <div className="share-head">
        <strong>{t('share.gmScreen')}</strong>
        <span className="muted small">
          {viewer === 'live'
            ? t('share.live')
            : viewer === 'failed'
              ? t('share.noConnection')
              : t('share.connectingShort')}
        </span>
        <span className="spacer" />
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          onClick={() => set({ large: !large })}
          aria-label={large ? t('share.smaller') : t('share.larger')}
          data-testid="share-size"
        >
          {large ? '▭' : '⛶'}
        </button>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          onClick={() => set({ hidden: true })}
          aria-label={t('share.hide')}
        >
          ×
        </button>
      </div>
      {viewer === 'failed' ? (
        <p className="share-fail small" role="alert">
          {t('share.failed')}
        </p>
      ) : (
        <video ref={video} autoPlay playsInline muted data-testid="share-video" />
      )}
    </section>
  )
}
