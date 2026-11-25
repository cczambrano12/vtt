import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import sharp, { type Metadata } from 'sharp'
import { env } from '../env'
import { AppError } from '../http/errors'

export type TileManifest = {
  tileSize: number
  cols: number
  rows: number
  width: number
  height: number
}

export type ProcessedImage = {
  sha256: string
  width: number
  height: number
  bytes: number
  thumbPath: string
  previewPath: string | null
  tileManifest: TileManifest | null
}

const TILE_SIZE = 2048
const MAX_TILES = 64
const PREVIEW_MAX = 2048
const ALLOWED_FORMATS = new Set(['jpeg', 'png', 'webp', 'avif', 'gif', 'tiff'])

export const assetFilePath = (sha: string) => path.join(env.uploadsDir, `${sha}.webp`)
export const thumbFilePath = (sha: string) => path.join(env.thumbsDir, `${sha}.webp`)
export const previewFilePath = (sha: string) => path.join(env.uploadsDir, `${sha}.preview.webp`)
export const tileDirPath = (sha: string) => path.join(env.tilesDir, sha)

export function writeAtomic(target: string, data: Buffer): void {
  mkdirSync(path.dirname(target), { recursive: true })
  const temp = `${target}.${process.pid}.${Date.now()}.tmp`
  writeFileSync(temp, data)
  renameSync(temp, target)
}

/**
 * Decode → rotate → re-encode to webp, then derive thumbnail, preview and
 * (for oversized maps) 2048 px tiles. Re-encoding strips EXIF and normalises
 * decoding cost on tablets.
 */
export async function processImage(input: Buffer): Promise<ProcessedImage> {
  let meta: Metadata
  try {
    meta = await sharp(input, { limitInputPixels: 160_000_000, failOn: 'error' }).metadata()
  } catch {
    throw new AppError(415, 'unsupported_image', 'That file is not a readable image.')
  }

  if (!meta.format || !ALLOWED_FORMATS.has(meta.format)) {
    throw new AppError(415, 'unsupported_image', 'Use a PNG, JPEG, WebP, AVIF, GIF or TIFF image.')
  }

  // The header can be fine while the pixel data is not (truncated or
  // corrupt files): that is a bad upload (415), not a server error.
  let encoded: { data: Buffer; info: { width: number; height: number; size: number } }
  try {
    encoded = await sharp(input, { limitInputPixels: 160_000_000, failOn: 'error' })
      .rotate()
      .webp({ quality: 84, effort: 4 })
      .toBuffer({ resolveWithObject: true })
  } catch {
    throw new AppError(415, 'unsupported_image', 'That image is damaged and could not be read.')
  }
  const { data, info } = encoded

  const width = info.width
  const height = info.height
  const sha = createHash('sha256').update(data).digest('hex')

  const fullPath = assetFilePath(sha)
  if (!existsSync(fullPath)) writeAtomic(fullPath, data)

  const thumb = await sharp(data)
    .resize({ width: 256, height: 256, fit: 'inside', withoutEnlargement: true })
    .webp({ quality: 80 })
    .toBuffer()
  const thumbName = `${sha}.webp`
  writeAtomic(thumbFilePath(sha), thumb)

  let previewPath: string | null = null
  if (width > PREVIEW_MAX || height > PREVIEW_MAX) {
    const preview = await sharp(data)
      .resize({ width: PREVIEW_MAX, height: PREVIEW_MAX, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 82 })
      .toBuffer()
    writeAtomic(previewFilePath(sha), preview)
    previewPath = `${sha}.preview.webp`
  }

  const tileManifest = await buildTiles(data, sha, width, height)

  return {
    sha256: sha,
    width,
    height,
    bytes: info.size,
    thumbPath: thumbName,
    previewPath,
    tileManifest,
  }
}

async function buildTiles(
  data: Buffer,
  sha: string,
  width: number,
  height: number,
): Promise<TileManifest | null> {
  if (width <= 4096 && height <= 4096) return null

  const cols = Math.ceil(width / TILE_SIZE)
  const rows = Math.ceil(height / TILE_SIZE)

  if (cols * rows > MAX_TILES) {
    throw new AppError(
      413,
      'image_too_large',
      'That map is too large to tile. Use an image under 16k × 16k.',
    )
  }

  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const left = col * TILE_SIZE
      const top = row * TILE_SIZE
      const tileWidth = Math.min(TILE_SIZE, width - left)
      const tileHeight = Math.min(TILE_SIZE, height - top)
      const tile = await sharp(data)
        .extract({ left, top, width: tileWidth, height: tileHeight })
        .webp({ quality: 84 })
        .toBuffer()
      writeAtomic(path.join(tileDirPath(sha), `${col}_${row}.webp`), tile)
    }
  }

  return { tileSize: TILE_SIZE, cols, rows, width, height }
}
