/**
 * Opaque, prefixed identifiers. Prefixes make logs and bug reports readable
 * ("tok_9f2… failed" beats "9f2… failed").
 */
export type Id<Prefix extends string = string> = string & { readonly __id?: Prefix }

const PREFIX_PATTERN = /^[a-z]{2,8}$/

export function newId(prefix: string): Id {
  if (!PREFIX_PATTERN.test(prefix)) throw new Error(`Invalid id prefix: ${prefix}`)
  return `${prefix}_${crypto.randomUUID().replaceAll('-', '').slice(0, 20)}`
}

/** 128-bit URL-safe random string, used for guest keys and invite codes. */
export function randomToken(bytes = 16): string {
  const buffer = new Uint8Array(bytes)
  crypto.getRandomValues(buffer)
  return Array.from(buffer, (b) => b.toString(16).padStart(2, '0')).join('')
}

/** Short, URL-safe random code (base64url, no padding). 16 bytes ≈ 22 chars. */
export function randomCode(bytes = 16): string {
  const buffer = new Uint8Array(bytes)
  crypto.getRandomValues(buffer)
  let binary = ''
  for (const byte of buffer) binary += String.fromCharCode(byte)
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
}
