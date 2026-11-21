import { useQuery } from '@tanstack/react-query'
import { useCallback, useState } from 'react'
import { getHealth } from './app/api'
import { Stage, type StageReadout } from './canvas/Stage'

const formatCoord = (value: number | undefined) =>
  value === undefined ? '—' : Math.round(value).toLocaleString('en-US')

export function App() {
  const [readout, setReadout] = useState<StageReadout>({ scale: 1, cursor: null })
  const handleReadout = useCallback((next: StageReadout) => setReadout(next), [])

  const health = useQuery({
    queryKey: ['health'],
    queryFn: getHealth,
    refetchInterval: 15_000,
    retry: 0,
  })

  const online = health.data?.ok === true

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">
            ◆
          </span>
          <span className="brand-name">VTT</span>
          <span className="brand-system">Shadowdark</span>
        </div>

        <div className={`status ${online ? 'status-ok' : 'status-down'}`}>
          <span className="status-dot" aria-hidden="true" />
          {online ? 'table ready' : health.isPending ? 'connecting…' : 'server offline'}
        </div>

        <div className="hint">drag to pan · wheel to zoom · drag a token</div>
      </header>

      <main className="table">
        <Stage onReadout={handleReadout} />
      </main>

      <footer className="statusbar">
        <span>zoom {Math.round(readout.scale * 100)}%</span>
        <span className="sep" />
        <span>
          cursor {formatCoord(readout.cursor?.x)} · {formatCoord(readout.cursor?.y)}
        </span>
        <span className="sep" />
        <span>world 3000 × 2000</span>
        <span className="spacer" />
        <span className="phase">phase 0 · scaffold</span>
      </footer>
    </div>
  )
}
