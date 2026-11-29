import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { ClientToServerEvents, ServerToClientEvents } from '@vtt/shared'
import type { FastifyInstance, LightMyRequestResponse } from 'fastify'
import { io as connect, type Socket } from 'socket.io-client'

export type ClientSocket = Socket<ServerToClientEvents, ClientToServerEvents>

export type TestContext = {
  app: FastifyInstance
  dataDir: string
  cleanup: () => Promise<void>
}

/**
 * Boots a fully migrated, isolated app. Must set environment variables before
 * importing the app modules, so each test file gets its own DATA_DIR.
 */
export async function createTestApp(options: { turn?: boolean } = {}): Promise<TestContext> {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'vtt-test-'))
  process.env.NODE_ENV = 'test'
  process.env.DATA_DIR = dataDir
  process.env.SESSION_SECRET = 'test-session-secret-not-for-production'
  process.env.APP_URL = 'http://localhost:5173'
  // Set, never deleted: the server loads the repo's .env for any key that is unset.
  process.env.STUN_URLS = 'stun:stun.cloudflare.com:3478'
  process.env.TURN_HOST = options.turn ? 'turn.test.invalid' : ''
  process.env.TURN_SECRET = options.turn ? 'test-turn-secret-not-for-production' : ''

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

/** Binds the app to an ephemeral port so real Socket.IO clients can connect. */
export async function listen(app: FastifyInstance): Promise<string> {
  await app.listen({ host: '127.0.0.1', port: 0 })
  const address = app.server.address()
  if (!address || typeof address === 'string') {
    throw new Error('Expected a TCP address from app.listen')
  }
  return `http://127.0.0.1:${address.port}`
}

export type SocketOptions = {
  /** Raw `vtt_session` cookie, for GM sockets. */
  cookie?: string
  /** Member token, for player sockets. */
  token?: string
  sessionId?: string
}

/** Opens a socket without waiting; attach event listeners before connecting. */
export function openSocket(url: string, options: SocketOptions): ClientSocket {
  return connect(url, {
    path: '/socket.io',
    transports: ['websocket'],
    reconnection: false,
    forceNew: true,
    auth: { token: options.token, sessionId: options.sessionId },
    extraHeaders: options.cookie ? { cookie: options.cookie } : undefined,
  })
}

export function waitConnected(socket: ClientSocket, timeoutMs = 5000): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('socket connect timeout')), timeoutMs)
    socket.once('connect', () => {
      clearTimeout(timer)
      resolve()
    })
    socket.once('connect_error', (error) => {
      clearTimeout(timer)
      reject(error)
    })
  })
}

export function once<T = unknown>(
  socket: ClientSocket,
  event: keyof ServerToClientEvents,
  timeoutMs = 5000,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timed out waiting for ${event}`)), timeoutMs)
    socket.once(
      event as never,
      ((payload: T) => {
        clearTimeout(timer)
        resolve(payload)
      }) as never,
    )
  })
}

/** Asserts that no event of this name arrives within the window. */
export function noEvent(
  socket: ClientSocket,
  event: keyof ServerToClientEvents,
  windowMs = 150,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const listener = () => {
      clearTimeout(timer)
      reject(new Error(`unexpected ${event}`))
    }
    const timer = setTimeout(() => {
      socket.off(event as never, listener as never)
      resolve()
    }, windowMs)
    socket.on(event as never, listener as never)
  })
}
