import type { Member } from '@vtt/shared'
import { useEffect, useRef } from 'react'
import { setSharePaused, stopShare } from '../share/session'
import { useShare } from '../share/state'

/**
 * The GM's share controls while sending: who is connected, pause, stop. A
 * viewer whose connection failed is named with the fallback advice, so the GM
 * knows to send the map as an image instead.
 */
export function ShareBar({ members }: { members: Record<string, Member> }) {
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
          aria-label="Dismiss"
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
      <strong>{paused ? 'Share paused' : 'Sharing your screen'}</strong>
      <span className="muted small" data-testid="share-count">
        {connected} watching
        {connecting > 0 ? ` · ${connecting} connecting` : ''}
      </span>
      <button
        type="button"
        className="btn btn-sm"
        onClick={() => void setSharePaused(!paused)}
        data-testid="share-pause"
      >
        {paused ? 'Resume' : 'Pause'}
      </button>
      <button
        type="button"
        className="btn btn-danger btn-sm"
        onClick={() => stopShare()}
        data-testid="share-stop"
      >
        Stop
      </button>
      {failed.length > 0 && (
        <span className="share-warn small">
          No connection to{' '}
          {failed.map((peer) => members[peer.memberId]?.displayName ?? 'a player').join(', ')}:
          their network blocks it. Share the map as an image instead.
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
        ▣ Show the GM’s screen
      </button>
    )
  }

  return (
    <section
      className={`share-view${large ? ' large' : ''}`}
      aria-label="The GM’s shared screen"
      data-testid="share-view"
      data-status={viewer}
    >
      <div className="share-head">
        <strong>GM’s screen</strong>
        <span className="muted small">
          {viewer === 'live' ? 'live' : viewer === 'failed' ? 'no connection' : 'connecting…'}
        </span>
        <span className="spacer" />
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          onClick={() => set({ large: !large })}
          aria-label={large ? 'Make smaller' : 'Make larger'}
          data-testid="share-size"
        >
          {large ? '▭' : '⛶'}
        </button>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          onClick={() => set({ hidden: true })}
          aria-label="Hide"
        >
          ×
        </button>
      </div>
      {viewer === 'failed' ? (
        <p className="share-fail small" role="alert">
          Your browser could not reach the GM’s screen; a firewall or strict network is blocking the
          video. The game still works. Ask the GM to share the map as an image instead.
        </p>
      ) : (
        <video ref={video} autoPlay playsInline muted data-testid="share-video" />
      )}
    </section>
  )
}
