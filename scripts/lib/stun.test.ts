import { createSocket, type Socket } from 'node:dgram'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import {
  Attr,
  Class,
  decode,
  encode,
  errorCode,
  fingerprint,
  longTermKey,
  messageIntegrity,
  Method,
  stunBinding,
  turnAllocate,
  xorAddress,
  attribute,
} from './stun'

const hex = (text: string) => Buffer.from(text.replace(/[^0-9a-f]/gi, ''), 'hex')

/** RFC 5769 §2.1, sample request (short-term credential). */
const SAMPLE_REQUEST = hex(`
  00 01 00 58 21 12 a4 42 b7 e7 a7 01 bc 34 d6 86 fa 87 df ae
  80 22 00 10 53 54 55 4e 20 74 65 73 74 20 63 6c 69 65 6e 74
  00 24 00 04 6e 00 01 ff
  80 29 00 08 93 2f f9 b1 51 26 3b 36
  00 06 00 09 65 76 74 6a 3a 68 36 76 59 20 20 20
  00 08 00 14 9a ea a7 0c bf d8 cb 56 78 1e f2 b5 b2 d3 f2 49 c1 b5 71 a2
  80 28 00 04 e5 7a 3b cf
`)

/** RFC 5769 §2.2, sample IPv4 response. */
const SAMPLE_RESPONSE = hex(`
  01 01 00 3c 21 12 a4 42 b7 e7 a7 01 bc 34 d6 86 fa 87 df ae
  80 22 00 0b 74 65 73 74 20 76 65 63 74 6f 72 20
  00 20 00 08 00 01 a1 47 e1 12 a6 43
  00 08 00 14 2b 91 f5 99 fd 9e 90 c3 8c 74 89 f9 2a f9 ba 53 f0 6b e7 d7
  80 28 00 04 c0 7d 4c 96
`)

describe('STUN encoding (RFC 5769 test vectors)', () => {
  it('computes the sample request MESSAGE-INTEGRITY and FINGERPRINT', () => {
    const key = Buffer.from('VOkJxbRl1RmTxUk/WvJxBt')
    const miOffset = SAMPLE_REQUEST.length - 24 - 8
    const mac = messageIntegrity(SAMPLE_REQUEST.subarray(0, miOffset), key)
    expect(mac.toString('hex')).toBe('9aeaa70cbfd8cb56781ef2b5b2d3f249c1b571a2')
    // The FINGERPRINT covers those integrity bytes, so matching it cross-checks both.
    expect(SAMPLE_REQUEST.subarray(miOffset + 4, miOffset + 24).equals(mac)).toBe(true)
    const crc = fingerprint(SAMPLE_REQUEST.subarray(0, SAMPLE_REQUEST.length - 8))
    expect(crc.toString(16)).toBe('e57a3bcf')
  })

  it('verifies the sample response and decodes its XOR-MAPPED-ADDRESS', () => {
    const key = Buffer.from('VOkJxbRl1RmTxUk/WvJxBt')
    const miOffset = SAMPLE_RESPONSE.length - 24 - 8
    expect(messageIntegrity(SAMPLE_RESPONSE.subarray(0, miOffset), key).toString('hex')).toBe(
      '2b91f599fd9e90c38c7489f92af9ba53f06be7d7',
    )
    const message = decode(SAMPLE_RESPONSE)
    expect(message.type).toBe(Method.binding | Class.success)
    const address = xorAddress(attribute(message, Attr.xorMappedAddress)!, message.transactionId)
    expect(address).toEqual({ family: 4, address: '192.0.2.1', port: 32853 })
  })

  it('round-trips its own messages', () => {
    const id = Buffer.alloc(12, 7)
    const packet = encode(
      Method.allocate | Class.request,
      id,
      [{ type: Attr.username, value: Buffer.from('user') }],
      Buffer.from('key'),
    )
    const message = decode(packet)
    expect(message.transactionId.equals(id)).toBe(true)
    expect(attribute(message, Attr.username)?.toString()).toBe('user')
    expect(attribute(message, Attr.messageIntegrity)).toHaveLength(20)
    expect(fingerprint(packet.subarray(0, packet.length - 8))).toBe(
      packet.readUInt32BE(packet.length - 4),
    )
  })
})

/* ------------------------------- fake server ------------------------------- */

const servers: Socket[] = []
afterEach(() => {
  for (const server of servers.splice(0)) server.close()
})

/**
 * Just enough of a TURN server: answers Binding, challenges Allocate with 401,
 * sends one 438 (stale nonce), then checks MESSAGE-INTEGRITY with the
 * long-term key and returns a relay address.
 */
async function fakeTurn(password: string): Promise<{ port: number; allocations: () => number }> {
  const server = createSocket('udp4')
  servers.push(server)
  const realm = 'vtt.test'
  let nonce = 'nonce-1'
  let staleSent = false
  // Like coturn: a nonce is only valid from the address:port it was issued to.
  const issuedTo = new Map<string, string>()
  let allocations = 0
  const xorValue = (address: string, port: number) => {
    const value = Buffer.alloc(8)
    value[1] = 0x01
    value.writeUInt16BE(port ^ 0x2112, 2)
    const raw = address.split('.').reduce((sum, part) => sum * 256 + Number(part), 0)
    value.writeUInt32BE((raw ^ 0x2112a442) >>> 0, 4)
    return value
  }
  const error = (code: number, reason: string) => {
    const value = Buffer.alloc(4 + reason.length)
    value[2] = Math.floor(code / 100)
    value[3] = code % 100
    value.write(reason, 4)
    return value
  }
  server.on('message', (data, peer) => {
    const message = decode(data)
    const method = message.type & 0x3eef
    const reply = (type: number, attributes: { type: number; value: Buffer }[]) =>
      server.send(encode(type, message.transactionId, attributes), peer.port, peer.address)

    if (method === Method.binding) {
      reply(Method.binding | Class.success, [
        { type: Attr.xorMappedAddress, value: xorValue(peer.address, peer.port) },
      ])
      return
    }
    const username = attribute(message, Attr.username)?.toString()
    const mi = attribute(message, Attr.messageIntegrity)
    const challenge = [
      { type: Attr.realm, value: Buffer.from(realm) },
      { type: Attr.nonce, value: Buffer.from(nonce) },
    ]
    const peerKey = `${peer.address}:${peer.port}`
    if (!username || !mi) {
      issuedTo.set(peerKey, nonce)
      reply(method | Class.error, [
        { type: Attr.errorCode, value: error(401, 'Unauthorized') },
        ...challenge,
      ])
      return
    }
    if (issuedTo.get(peerKey) !== attribute(message, Attr.nonce)?.toString()) {
      issuedTo.set(peerKey, nonce)
      reply(method | Class.error, [
        { type: Attr.errorCode, value: error(438, 'Stale Nonce') },
        ...challenge,
      ])
      return
    }
    if (method === Method.allocate && !staleSent) {
      staleSent = true
      nonce = 'nonce-2'
      issuedTo.set(peerKey, nonce)
      reply(method | Class.error, [
        { type: Attr.errorCode, value: error(438, 'Stale Nonce') },
        { type: Attr.realm, value: Buffer.from(realm) },
        { type: Attr.nonce, value: Buffer.from(nonce) },
      ])
      return
    }
    // Locate the MI attribute and verify it over everything before it.
    let offset = 20
    while (offset < data.length && data.readUInt16BE(offset) !== Attr.messageIntegrity) {
      const size = data.readUInt16BE(offset + 2)
      offset += 4 + size + ((4 - (size % 4)) % 4)
    }
    const expected = messageIntegrity(
      data.subarray(0, offset),
      longTermKey(username, realm, password),
    )
    if (!expected.equals(mi)) {
      reply(method | Class.error, [
        { type: Attr.errorCode, value: error(401, 'Unauthorized') },
        ...challenge,
      ])
      return
    }
    if (method === Method.allocate) {
      allocations += 1
      reply(Method.allocate | Class.success, [
        { type: Attr.xorRelayedAddress, value: xorValue('127.0.0.1', 49170) },
      ])
    } else {
      reply(method | Class.success, [])
    }
  })
  await new Promise<void>((resolve) => server.bind(0, '127.0.0.1', () => resolve()))
  return { port: (server.address() as AddressInfo).port, allocations: () => allocations }
}

describe('STUN/TURN client against a fake server', () => {
  it('gets a mapped address from a Binding request', async () => {
    const server = await fakeTurn('secret')
    const result = await stunBinding('127.0.0.1', server.port, 2000)
    expect(result.mapped?.address).toBe('127.0.0.1')
  })

  it('allocates with the right password, retrying a stale nonce', async () => {
    const server = await fakeTurn('right-password')
    const result = await turnAllocate(
      '127.0.0.1',
      server.port,
      '1700000000:preflight',
      'right-password',
    )
    expect(result.realm).toBe('vtt.test')
    expect(result.relayed).toEqual({ family: 4, address: '127.0.0.1', port: 49170 })
    expect(server.allocations()).toBe(1)
  })

  it('reports a secret mismatch clearly', async () => {
    const server = await fakeTurn('coturn-secret')
    await expect(
      turnAllocate('127.0.0.1', server.port, '1700000000:preflight', 'app-secret'),
    ).rejects.toThrow(/TURN_SECRET differs/)
  })

  it('times out when nothing answers', async () => {
    await expect(stunBinding('127.0.0.1', 9, 600)).rejects.toThrow(/no STUN response/)
  })
})

describe('error codes', () => {
  it('decodes class and number', () => {
    const value = Buffer.from([0, 0, 4, 38, ...Buffer.from('Stale Nonce')])
    const message = decode(
      encode(Method.allocate | Class.error, Buffer.alloc(12), [{ type: Attr.errorCode, value }]),
    )
    expect(errorCode(message)).toEqual({ code: 438, reason: 'Stale Nonce' })
  })
})
