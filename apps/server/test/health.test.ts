import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

describe('GET /api/health', () => {
  let app: FastifyInstance
  let dataDir: string

  beforeAll(async () => {
    dataDir = mkdtempSync(path.join(tmpdir(), 'vtt-health-'))
    process.env.DATA_DIR = dataDir
    process.env.NODE_ENV = 'test'
    const { buildApp } = await import('../src/app')
    app = await buildApp()
  })

  afterAll(async () => {
    await app.close()
    rmSync(dataDir, { recursive: true, force: true })
  })

  it('reports ok with a reachable database', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/health' })
    expect(response.statusCode).toBe(200)
    const body = response.json() as { ok: boolean; db: string }
    expect(body.ok).toBe(true)
    expect(body.db).toBe('ok')
  })

  it('does not cache the health response', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/health' })
    expect(response.headers['cache-control']).toBe('no-store')
  })

  it('sends the security headers a reverse proxy used to add', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/health' })
    expect(response.headers['permissions-policy']).toBe(
      'camera=(), microphone=(), geolocation=(), display-capture=(self)',
    )
    expect(response.headers['x-content-type-options']).toBe('nosniff')
    expect(response.headers['referrer-policy']).toBe('no-referrer')
  })
})
