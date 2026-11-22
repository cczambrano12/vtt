import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { FastifyInstance, LightMyRequestResponse } from 'fastify'

export type TestContext = {
  app: FastifyInstance
  dataDir: string
  cleanup: () => Promise<void>
}

/**
 * Boots a fully migrated, isolated app. Must set environment variables before
 * importing the app modules, so each test file gets its own DATA_DIR.
 */
export async function createTestApp(): Promise<TestContext> {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'vtt-test-'))
  process.env.NODE_ENV = 'test'
  process.env.DATA_DIR = dataDir
  process.env.SESSION_SECRET = 'test-session-secret-not-for-production'
  process.env.APP_URL = 'http://localhost:5173'
  delete process.env.TURN_HOST
  delete process.env.TURN_SECRET

  const { runMigrations } = await import('../src/db/migrate')
  const { buildApp } = await import('../src/app')
  const { sqlite } = await import('../src/db/client')

  runMigrations()
  const app = await buildApp()

  return {
    app,
    dataDir,
    cleanup: async () => {
      await app.close()
      sqlite.close()
      rmSync(dataDir, { recursive: true, force: true })
    },
  }
}

/** Extracts the `vtt_session` cookie from a response, ready for a Cookie header. */
export function sessionCookie(response: LightMyRequestResponse): string {
  const cookie = response.cookies.find((entry) => entry.name === 'vtt_session')
  if (!cookie) throw new Error('No vtt_session cookie on the response')
  return `vtt_session=${cookie.value}`
}

export type MultipartFile = {
  body: Buffer
  contentType: string
}

/** Minimal multipart/form-data encoder for `app.inject()`. */
export function multipart(
  filename: string,
  mime: string,
  data: Buffer,
  fieldName = 'file',
): MultipartFile {
  const boundary = `----vtttest${Math.random().toString(16).slice(2)}`
  const head = Buffer.from(
    `--${boundary}\r\n` +
      `Content-Disposition: form-data; name="${fieldName}"; filename="${filename}"\r\n` +
      `Content-Type: ${mime}\r\n\r\n`,
  )
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`)
  return {
    body: Buffer.concat([head, data, tail]),
    contentType: `multipart/form-data; boundary=${boundary}`,
  }
}

/** A tiny valid PNG made by sharp, so uploads exercise the real decode path. */
export async function samplePng(width = 32, height = 24): Promise<Buffer> {
  const sharp = (await import('sharp')).default
  return sharp({
    create: {
      width,
      height,
      channels: 3,
      background: { r: 180, g: 40, b: 30 },
    },
  })
    .png()
    .toBuffer()
}
