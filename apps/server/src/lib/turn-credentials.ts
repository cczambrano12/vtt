import { createHmac } from 'node:crypto'

/**
 * TURN REST API credentials (coturn `use-auth-secret`):
 *   username   = "<unixExpiry>:<identity>"
 *   credential = base64(HMAC-SHA1(static-auth-secret, username))
 * Shared by `/api/turn` and `pnpm preflight`, so both always agree with coturn.
 */
export function turnCredentials(
  secret: string,
  identity: string,
  ttlSeconds: number,
  nowMs = Date.now(),
): { username: string; credential: string } {
  const expiry = Math.floor(nowMs / 1000) + ttlSeconds
  const username = `${expiry}:${identity}`
  const credential = createHmac('sha1', secret).update(username).digest('base64')
  return { username, credential }
}
