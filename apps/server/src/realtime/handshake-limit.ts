import type { IncomingMessage } from 'node:http'

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1'])

/**
 * The client's address. cloudflared reaches the app over loopback and sets
 * X-Forwarded-For, so the header is trusted only when the direct peer is
 * loopback (the same rule as Fastify's `trustProxy: 'loopback'`); anything else
 * uses the socket address.
 */
export function clientAddress(request: IncomingMessage): string {
  const direct = request.socket.remoteAddress ?? 'unknown'
  if (!LOOPBACK.has(direct)) return direct
  const forwarded = request.headers['x-forwarded-for']
  const first = (Array.isArray(forwarded) ? forwarded[0] : forwarded)?.split(',')[0]?.trim()
  return first || direct
}

export const isLoopback = (address: string): boolean => LOOPBACK.has(address)

/**
 * Fixed-window counter per address for socket handshakes. HTTP routes already
 * have per-IP limits; without this, a script could hammer the handshake (and
 * its token verification and DB lookups) as fast as it likes.
 */
export function handshakeLimiter(limit: number, windowMs: number, now: () => number = Date.now) {
  const windows = new Map<string, { start: number; count: number }>()
  return (address: string): boolean => {
    const at = now()
    const entry = windows.get(address)
    if (!entry || at - entry.start >= windowMs) {
      windows.set(address, { start: at, count: 1 })
      // Opportunistic cleanup keeps the map from growing without bound.
      if (windows.size > 10_000) {
        for (const [key, value] of windows) if (at - value.start >= windowMs) windows.delete(key)
      }
      return true
    }
    entry.count += 1
    return entry.count <= limit
  }
}
