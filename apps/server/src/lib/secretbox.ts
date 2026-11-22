import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'
import { env } from '../env'

/**
 * Small authenticated-encryption helper for values we must be able to redisplay
 * but should not store in plaintext (invite codes). AES-256-GCM with a key
 * derived from SESSION_SECRET.
 */

const key = createHash('sha256').update(`${env.sessionSecret}:vtt-secretbox-v1`).digest()
const b64 = (buffer: Buffer) => buffer.toString('base64url')

export function seal(plain: string): string {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
  return `${b64(iv)}.${b64(cipher.getAuthTag())}.${b64(encrypted)}`
}

export function open(sealed: string): string | null {
  const [iv, tag, data] = sealed.split('.')
  if (!iv || !tag || !data) return null
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'))
    decipher.setAuthTag(Buffer.from(tag, 'base64url'))
    const plain = Buffer.concat([decipher.update(Buffer.from(data, 'base64url')), decipher.final()])
    return plain.toString('utf8')
  } catch {
    return null
  }
}
