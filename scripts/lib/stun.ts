/**
 * A minimal STUN/TURN client (RFC 5389 / RFC 8656), enough for preflight to
 * prove two things before a session:
 *
 *   1. UDP reaches coturn on 3478 (a Binding request gets a mapped address);
 *   2. the app's TURN_SECRET matches coturn's static-auth-secret (an
 *      authenticated Allocate succeeds and returns a relay address).
 *
 * Node built-ins only (dgram, crypto, zlib's crc32).
 */
import { createHash, createHmac, randomBytes } from 'node:crypto'
import { createSocket } from 'node:dgram'
import { crc32 } from 'node:zlib'

export const MAGIC_COOKIE = 0x2112a442

export const Method = { binding: 0x001, allocate: 0x003, refresh: 0x004 } as const
export const Class = { request: 0x000, success: 0x100, error: 0x110 } as const

export const Attr = {
  mappedAddress: 0x0001,
  username: 0x0006,
  messageIntegrity: 0x0008,
  errorCode: 0x0009,
  lifetime: 0x000d,
  xorRelayedAddress: 0x0016,
  realm: 0x0014,
  nonce: 0x0015,
  requestedTransport: 0x0019,
  xorMappedAddress: 0x0020,
  software: 0x8022,
  fingerprint: 0x8028,
} as const

export type Address = { family: 4 | 6; address: string; port: number }

export type StunMessage = {
  type: number
  transactionId: Buffer
  attributes: { type: number; value: Buffer }[]
}

const pad4 = (length: number) => (4 - (length % 4)) % 4

/** Serialises a message; `integrityKey` appends MESSAGE-INTEGRITY, then FINGERPRINT. */
export function encode(
  type: number,
  transactionId: Buffer,
  attributes: { type: number; value: Buffer }[],
  integrityKey?: Buffer,
): Buffer {
  const parts: Buffer[] = []
  for (const attribute of attributes) {
    const header = Buffer.alloc(4)
    header.writeUInt16BE(attribute.type, 0)
    header.writeUInt16BE(attribute.value.length, 2)
    parts.push(header, attribute.value, Buffer.alloc(pad4(attribute.value.length)))
  }
  let body = Buffer.concat(parts)
  const header = (bodyLength: number) => {
    const head = Buffer.alloc(20)
    head.writeUInt16BE(type, 0)
    head.writeUInt16BE(bodyLength, 2)
    head.writeUInt32BE(MAGIC_COOKIE, 4)
    transactionId.copy(head, 8)
    return head
  }
  if (integrityKey) {
    const mac = messageIntegrity(Buffer.concat([header(body.length), body]), integrityKey)
    const attribute = Buffer.alloc(4)
    attribute.writeUInt16BE(Attr.messageIntegrity, 0)
    attribute.writeUInt16BE(20, 2)
    body = Buffer.concat([body, attribute, mac])
  }
  const crc = fingerprint(Buffer.concat([header(body.length), body]))
  const attribute = Buffer.alloc(8)
  attribute.writeUInt16BE(Attr.fingerprint, 0)
  attribute.writeUInt16BE(4, 2)
  attribute.writeUInt32BE(crc, 4)
  body = Buffer.concat([body, attribute])
  return Buffer.concat([header(body.length), body])
}

/**
 * HMAC-SHA1 over `prefix` (header + attributes before MESSAGE-INTEGRITY),
 * with the header's length field covering the 24-byte MI attribute.
 */
export function messageIntegrity(prefix: Buffer, key: Buffer): Buffer {
  const copy = Buffer.from(prefix)
  copy.writeUInt16BE(prefix.length - 20 + 24, 2)
  return createHmac('sha1', key).update(copy).digest()
}

/** CRC-32 over `prefix` with the length field covering FINGERPRINT, XOR "STUN". */
export function fingerprint(prefix: Buffer): number {
  const copy = Buffer.from(prefix)
  copy.writeUInt16BE(prefix.length - 20 + 8, 2)
  return (crc32(copy) ^ 0x5354554e) >>> 0
}

/** Long-term credential key: MD5(username:realm:password). */
export const longTermKey = (username: string, realm: string, password: string): Buffer =>
  createHash('md5').update(`${username}:${realm}:${password}`).digest()

export function decode(buffer: Buffer): StunMessage {
  if (buffer.length < 20) throw new Error('short STUN message')
  if (buffer.readUInt32BE(4) !== MAGIC_COOKIE) throw new Error('not a STUN message')
  const length = buffer.readUInt16BE(2)
  const end = 20 + length
  if (end > buffer.length) throw new Error('truncated STUN message')
  const attributes: StunMessage['attributes'] = []
  let offset = 20
  while (offset + 4 <= end) {
    const type = buffer.readUInt16BE(offset)
    const size = buffer.readUInt16BE(offset + 2)
    attributes.push({ type, value: buffer.subarray(offset + 4, offset + 4 + size) })
    offset += 4 + size + pad4(size)
  }
  return { type: buffer.readUInt16BE(0), transactionId: buffer.subarray(8, 20), attributes }
}

export const attribute = (message: StunMessage, type: number) =>
  message.attributes.find((entry) => entry.type === type)?.value

export function xorAddress(value: Buffer, transactionId: Buffer): Address {
  const family = value[1] === 0x02 ? 6 : 4
  const port = value.readUInt16BE(2) ^ (MAGIC_COOKIE >>> 16)
  if (family === 4) {
    const raw = value.readUInt32BE(4) ^ MAGIC_COOKIE
    const address = [24, 16, 8, 0].map((shift) => (raw >>> shift) & 0xff).join('.')
    return { family, address, port }
  }
  const mask = Buffer.concat([Buffer.alloc(4), transactionId])
  mask.writeUInt32BE(MAGIC_COOKIE, 0)
  const bytes = Buffer.alloc(16)
  for (let index = 0; index < 16; index++) bytes[index] = value[4 + index]! ^ mask[index]!
  const groups: string[] = []
  for (let index = 0; index < 16; index += 2) groups.push(bytes.readUInt16BE(index).toString(16))
  return { family, address: groups.join(':'), port }
}

export function errorCode(message: StunMessage): { code: number; reason: string } | null {
  const value = attribute(message, Attr.errorCode)
  if (!value) return null
  return {
    code: (value[2]! & 0x07) * 100 + value[3]!,
    reason: value.subarray(4).toString('utf8'),
  }
}

/* --------------------------------- client --------------------------------- */

/**
 * One UDP socket for a series of requests. TURN binds nonces and allocations to
 * the client's 5-tuple (address *and port*), so an Allocate and the Refresh
 * that follows must come from the same socket; a new socket per request gets
 * "438 Stale Nonce" forever from a real coturn.
 */
export class StunSession {
  private readonly socket
  private readonly waiting = new Map<string, (message: StunMessage) => void>()
  private failure: Error | null = null

  constructor(
    private readonly host: string,
    private readonly port: number,
  ) {
    this.socket = createSocket(host.includes(':') ? 'udp6' : 'udp4')
    this.socket.on('message', (data) => {
      try {
        const message = decode(data)
        this.waiting.get(message.transactionId.toString('hex'))?.(message)
      } catch {
        /* not ours */
      }
    })
    this.socket.on('error', (error) => {
      this.failure = error
    })
  }

  /** Sends a request, retransmitting (RFC 5389 §7.2.1, simplified) until `timeoutMs`. */
  request(build: (transactionId: Buffer) => Buffer, timeoutMs = 3000): Promise<StunMessage> {
    return new Promise((resolve, reject) => {
      const transactionId = randomBytes(12)
      const key = transactionId.toString('hex')
      const packet = build(transactionId)
      let interval = 250
      let timer: ReturnType<typeof setTimeout> | null = null
      const done = (error: Error | null, message?: StunMessage) => {
        if (timer) clearTimeout(timer)
        clearTimeout(deadline)
        this.waiting.delete(key)
        if (error) reject(error)
        else resolve(message!)
      }
      const deadline = setTimeout(
        () =>
          done(
            this.failure ??
              new Error(`no STUN response from ${this.host}:${this.port} within ${timeoutMs} ms`),
          ),
        timeoutMs,
      )
      this.waiting.set(key, (message) => done(null, message))
      const send = () => {
        this.socket.send(packet, this.port, this.host, (error) => error && done(error))
        timer = setTimeout(send, interval)
        interval = Math.min(interval * 2, 1600)
      }
      send()
    })
  }

  close(): void {
    this.socket.close()
  }
}

/** A single request on its own socket (fine for Binding; not for TURN flows). */
export async function transact(
  host: string,
  port: number,
  build: (transactionId: Buffer) => Buffer,
  timeoutMs = 3000,
): Promise<StunMessage> {
  const session = new StunSession(host, port)
  try {
    return await session.request(build, timeoutMs)
  } finally {
    session.close()
  }
}

/** Binding request: proves the server answers on UDP and reports our public address. */
export async function stunBinding(host: string, port = 3478, timeoutMs = 3000) {
  const started = Date.now()
  const response = await transact(
    host,
    port,
    (id) => encode(Method.binding | Class.request, id, []),
    timeoutMs,
  )
  if (response.type !== (Method.binding | Class.success)) {
    throw new Error(`binding failed (type 0x${response.type.toString(16)})`)
  }
  const xor = attribute(response, Attr.xorMappedAddress)
  const mapped = xor ? xorAddress(xor, response.transactionId) : null
  return { mapped, rttMs: Date.now() - started }
}

/**
 * Authenticated TURN Allocate with long-term credentials. Success proves the
 * username/credential pair (minted from TURN_SECRET) is accepted by coturn.
 * The allocation is released straight away with a zero-lifetime Refresh.
 */
export async function turnAllocate(
  host: string,
  port: number,
  username: string,
  password: string,
  timeoutMs = 4000,
): Promise<{ relayed: Address | null; realm: string }> {
  const session = new StunSession(host, port)
  try {
    return await allocateOn(session, username, password, timeoutMs)
  } finally {
    session.close()
  }
}

async function allocateOn(
  session: StunSession,
  username: string,
  password: string,
  timeoutMs: number,
): Promise<{ relayed: Address | null; realm: string }> {
  const udp = Buffer.alloc(4)
  udp[0] = 17 // REQUESTED-TRANSPORT: UDP
  const challenge = await session.request(
    (id) =>
      encode(Method.allocate | Class.request, id, [{ type: Attr.requestedTransport, value: udp }]),
    timeoutMs,
  )
  const first = errorCode(challenge)
  if (!first || first.code !== 401) {
    throw new Error(
      `expected a 401 challenge, got ${first ? first.code : 'success'} unauthenticated`,
    )
  }
  const realm = attribute(challenge, Attr.realm)?.toString('utf8') ?? ''
  let nonce = attribute(challenge, Attr.nonce)

  for (let attempt = 0; attempt < 2; attempt++) {
    const key = longTermKey(username, realm, password)
    const auth = [
      { type: Attr.requestedTransport, value: udp },
      { type: Attr.username, value: Buffer.from(username) },
      { type: Attr.realm, value: Buffer.from(realm) },
      { type: Attr.nonce, value: nonce ?? Buffer.alloc(0) },
    ]
    const response = await session.request(
      (id) => encode(Method.allocate | Class.request, id, auth, key),
      timeoutMs,
    )
    if (response.type === (Method.allocate | Class.success)) {
      const relayedValue = attribute(response, Attr.xorRelayedAddress)
      const relayed = relayedValue ? xorAddress(relayedValue, response.transactionId) : null
      // Best effort: free the relay port now rather than in 10 minutes.
      const lifetime = Buffer.alloc(4)
      await session
        .request(
          (id) =>
            encode(
              Method.refresh | Class.request,
              id,
              [
                { type: Attr.lifetime, value: lifetime },
                { type: Attr.username, value: Buffer.from(username) },
                { type: Attr.realm, value: Buffer.from(realm) },
                { type: Attr.nonce, value: nonce ?? Buffer.alloc(0) },
              ],
              key,
            ),
          1500,
        )
        .catch(() => undefined)
      return { relayed, realm }
    }
    const error = errorCode(response)
    if (error?.code === 438) {
      nonce = attribute(response, Attr.nonce) // stale nonce: retry once with the new one
      continue
    }
    if (error?.code === 401) {
      throw new Error(
        'coturn rejected the credentials: TURN_SECRET differs from static-auth-secret',
      )
    }
    throw new Error(`allocate failed: ${error ? `${error.code} ${error.reason}` : 'unknown'}`)
  }
  throw new Error('allocate failed: nonce kept going stale')
}
