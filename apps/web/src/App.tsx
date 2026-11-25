import { lazy, Suspense } from 'react'
import { Link, useRoute } from './app/router'
import { useT } from './i18n'
import { LanguageSwitch, Loading } from './ui/common'

// Each page is its own chunk: a player opening an invite downloads the join
// page, then the table (with Pixi); never the GM's campaign editor.
const Campaign = lazy(() => import('./pages/Campaign').then((m) => ({ default: m.Campaign })))
const Home = lazy(() => import('./pages/Home').then((m) => ({ default: m.Home })))
const Join = lazy(() => import('./pages/Join').then((m) => ({ default: m.Join })))
const Table = lazy(() => import('./pages/Table').then((m) => ({ default: m.Table })))

export function App() {
  const route = useRoute()
  const t = useT()

  if (route.name === 'table') {
    return (
      <Suspense fallback={<Loading label={t('app.openingTable')} />}>
        <Table sessionId={route.sessionId} />
      </Suspense>
    )
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <Link href="/" className="brand">
          <span className="brand-mark" aria-hidden="true">
            ◆
          </span>
          <span className="brand-name">VTT</span>
          <span className="brand-system">{t('app.system')}</span>
        </Link>
        <div className="hint">{t('app.tagline')}</div>
        <LanguageSwitch />
      </header>

      <main className="page-scroll">
        <Suspense fallback={<Loading />}>
          {route.name === 'home' && <Home />}
          {route.name === 'campaign' && <Campaign id={route.id} />}
          {route.name === 'join' && <Join code={route.code} />}
        </Suspense>
        {route.name === 'notFound' && (
          <div className="page narrow">
            <div className="hero">
              <span className="hero-mark" aria-hidden="true">
                ◆
              </span>
              <h1>{t('app.notFound.title')}</h1>
              <p className="lede">{t('app.notFound.body', { path: route.path })}</p>
            </div>
            <Link href="/" className="btn">
              {t('app.notFound.back')}
            </Link>
          </div>
        )}
      </main>
    </div>
  )
}
