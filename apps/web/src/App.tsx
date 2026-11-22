import { Link, useRoute } from './app/router'
import { Campaign } from './pages/Campaign'
import { Home } from './pages/Home'
import { Join } from './pages/Join'
import { Table } from './pages/Table'

export function App() {
  const route = useRoute()

  if (route.name === 'table') return <Table sessionId={route.sessionId} />

  return (
    <div className="app-shell">
      <header className="topbar">
        <Link href="/" className="brand">
          <span className="brand-mark" aria-hidden="true">
            ◆
          </span>
          <span className="brand-name">VTT</span>
          <span className="brand-system">Shadowdark</span>
        </Link>
        <div className="hint">self-hosted table · your map, your dice, your data</div>
      </header>

      <main className="page-scroll">
        {route.name === 'home' && <Home />}
        {route.name === 'campaign' && <Campaign id={route.id} />}
        {route.name === 'join' && <Join code={route.code} />}
        {route.name === 'notFound' && (
          <div className="page narrow">
            <div className="hero">
              <span className="hero-mark" aria-hidden="true">
                ◆
              </span>
              <h1>Nothing here</h1>
              <p className="lede">{route.path} is not a page.</p>
            </div>
            <Link href="/" className="btn">
              Back to the lobby
            </Link>
          </div>
        )}
      </main>
    </div>
  )
}
