import { useEffect, useState, type AnchorHTMLAttributes, type ReactNode } from 'react'

export type Route =
  | { name: 'home' }
  | { name: 'campaign'; id: string }
  | { name: 'join'; code: string }
  | { name: 'table'; sessionId: string }
  | { name: 'notFound'; path: string }

export function parsePath(pathname: string): Route {
  const parts = pathname.replace(/\/+$/, '').split('/').filter(Boolean)

  if (parts.length === 0) return { name: 'home' }

  if (parts[0] === 'campaigns' && parts[1]) return { name: 'campaign', id: parts[1] }
  if (parts[0] === 'j' && parts[1]) return { name: 'join', code: decodeURIComponent(parts[1]) }
  if (parts[0] === 's' && parts[1]) return { name: 'table', sessionId: parts[1] }

  return { name: 'notFound', path: pathname }
}

export function navigate(to: string, options: { replace?: boolean } = {}): void {
  if (options.replace) window.history.replaceState(null, '', to)
  else window.history.pushState(null, '', to)
  window.dispatchEvent(new PopStateEvent('popstate'))
}

export function useRoute(): Route {
  const [route, setRoute] = useState<Route>(() => parsePath(window.location.pathname))

  useEffect(() => {
    const onChange = () => setRoute(parsePath(window.location.pathname))
    window.addEventListener('popstate', onChange)
    return () => window.removeEventListener('popstate', onChange)
  }, [])

  return route
}

type LinkProps = AnchorHTMLAttributes<HTMLAnchorElement> & { href: string; children: ReactNode }

export function Link({ href, children, onClick, ...rest }: LinkProps) {
  return (
    <a
      href={href}
      {...rest}
      onClick={(event) => {
        onClick?.(event)
        if (event.defaultPrevented) return
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
        if (event.button !== 0) return
        event.preventDefault()
        navigate(href)
      }}
    >
      {children}
    </a>
  )
}
