import { crc32, deflateRawSync, inflateRawSync } from 'node:zlib'

/**
 * A small ZIP writer and a strict ZIP reader (APPNOTE 6.3, no ZIP64), enough
 * for campaign export/import without a dependency.
 *
 * The reader is defensive because it handles uploads: only stored or
 * deflated entries, no encryption, every entry's size and CRC checked, the
 * inflated size capped at the declared size (zip bombs cannot expand past
 * what they claim), and bounds on entry count and total size. Callers still
 * validate entry names.
 */

export type ZipEntry = { name: string; data: Buffer }
export type ZipLimits = { maxEntries: number; maxEntrySize: number; maxTotalSize: number }

const LOCAL = 0x04034b50
const CENTRAL = 0x02014b50
const END = 0x06054b50
const UTF8 = 0x0800

export class ZipError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ZipError'
  }
}

/** DOS date/time for "now"; nobody reads it back, but tools display it. */
function dosStamp(date = new Date()): { time: number; date: number } {
  return {
    time: (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2),
    date: ((date.getFullYear() - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
  }
}

/**
 * Builds an archive. Already-compressed data (WebP) is stored; everything else
 * is deflated when that actually saves space.
 */
export function writeZip(entries: ZipEntry[]): Buffer {
  if (entries.length >= 0xffff) throw new ZipError('Too many entries for a ZIP without ZIP64.')
  const stamp = dosStamp()
  const locals: Buffer[] = []
  const centrals: Buffer[] = []
  let offset = 0

  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8')
    const crc = crc32(entry.data) >>> 0
    const compressible = !entry.name.endsWith('.webp')
    const deflated = compressible ? deflateRawSync(entry.data, { level: 6 }) : null
    const useDeflate = deflated !== null && deflated.length < entry.data.length
    const body = useDeflate ? deflated : entry.data
    const method = useDeflate ? 8 : 0
    if (offset + 30 + name.length + body.length > 0xffffffff) {
      throw new ZipError('Archive is larger than 4 GB.')
    }

    const local = Buffer.alloc(30)
    local.writeUInt32LE(LOCAL, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(UTF8, 6)
    local.writeUInt16LE(method, 8)
    local.writeUInt16LE(stamp.time, 10)
    local.writeUInt16LE(stamp.date, 12)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(body.length, 18)
    local.writeUInt32LE(entry.data.length, 22)
    local.writeUInt16LE(name.length, 26)
    local.writeUInt16LE(0, 28)
    locals.push(local, name, body)

    const central = Buffer.alloc(46)
    central.writeUInt32LE(CENTRAL, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(UTF8, 8)
    central.writeUInt16LE(method, 10)
    central.writeUInt16LE(stamp.time, 12)
    central.writeUInt16LE(stamp.date, 14)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(body.length, 20)
    central.writeUInt32LE(entry.data.length, 24)
    central.writeUInt16LE(name.length, 28)
    central.writeUInt32LE(offset, 42)
    centrals.push(central, name)

    offset += 30 + name.length + body.length
  }

  const directory = Buffer.concat(centrals)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(END, 0)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(directory.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, directory, end])
}

export function readZip(buffer: Buffer, limits: ZipLimits): ZipEntry[] {
  // The end record sits in the last 22 bytes plus an optional comment (≤ 64 KB).
  let endAt = -1
  for (let index = buffer.length - 22; index >= Math.max(0, buffer.length - 22 - 0xffff); index--) {
    if (buffer.readUInt32LE(index) === END) {
      endAt = index
      break
    }
  }
  if (endAt < 0) throw new ZipError('Not a ZIP archive.')
  const count = buffer.readUInt16LE(endAt + 10)
  const directorySize = buffer.readUInt32LE(endAt + 12)
  const directoryAt = buffer.readUInt32LE(endAt + 16)
  if (count > limits.maxEntries) throw new ZipError(`Too many files in the archive (${count}).`)
  if (directoryAt + directorySize > endAt) throw new ZipError('Corrupt ZIP directory.')

  const entries: ZipEntry[] = []
  const seen = new Set<string>()
  let total = 0
  let cursor = directoryAt
  for (let index = 0; index < count; index++) {
    if (cursor + 46 > endAt || buffer.readUInt32LE(cursor) !== CENTRAL) {
      throw new ZipError('Corrupt ZIP directory.')
    }
    const flags = buffer.readUInt16LE(cursor + 8)
    const method = buffer.readUInt16LE(cursor + 10)
    const crc = buffer.readUInt32LE(cursor + 16)
    const compressedSize = buffer.readUInt32LE(cursor + 20)
    const size = buffer.readUInt32LE(cursor + 24)
    const nameLength = buffer.readUInt16LE(cursor + 28)
    const extraLength = buffer.readUInt16LE(cursor + 30)
    const commentLength = buffer.readUInt16LE(cursor + 32)
    const localAt = buffer.readUInt32LE(cursor + 42)
    const name = buffer.toString('utf8', cursor + 46, cursor + 46 + nameLength)
    cursor += 46 + nameLength + extraLength + commentLength

    if (flags & 0x0001) throw new ZipError('Encrypted archives are not supported.')
    if (method !== 0 && method !== 8) throw new ZipError(`Unsupported compression in ${name}.`)
    if (size > limits.maxEntrySize) throw new ZipError(`${name} is too large.`)
    total += size
    if (total > limits.maxTotalSize) throw new ZipError('The archive expands to too much data.')
    if (seen.has(name)) throw new ZipError(`Duplicate entry ${name}.`)
    seen.add(name)
    if (name.endsWith('/')) continue

    if (localAt + 30 > buffer.length || buffer.readUInt32LE(localAt) !== LOCAL) {
      throw new ZipError(`Corrupt entry ${name}.`)
    }
    const dataAt =
      localAt + 30 + buffer.readUInt16LE(localAt + 26) + buffer.readUInt16LE(localAt + 28)
    if (dataAt + compressedSize > buffer.length) throw new ZipError(`Truncated entry ${name}.`)
    const raw = buffer.subarray(dataAt, dataAt + compressedSize)
    let data: Buffer
    try {
      // maxOutputLength caps inflation at the declared size: a bomb fails here.
      data =
        method === 8
          ? inflateRawSync(raw, { maxOutputLength: Math.max(1, size) })
          : Buffer.from(raw)
    } catch {
      throw new ZipError(`${name} does not decompress to its declared size.`)
    }
    if (data.length !== size) throw new ZipError(`${name} has the wrong size.`)
    if (crc32(data) >>> 0 !== crc) throw new ZipError(`${name} failed its checksum.`)
    entries.push({ name, data })
  }
  return entries
}
