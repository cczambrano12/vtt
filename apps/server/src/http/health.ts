import { randomUUID } from 'node:crypto'
import type { FastifyPluginAsync } from 'fastify'
import { sqlite } from '../db/client'

const startedAt = Date.now()
/**
 * Random per process. Preflight compares the id seen through the public URL
 * with the one on loopback, proving the internet reaches *this* app.
 */
export const instanceId = randomUUID()

export const healthRoutes: FastifyPluginAsync = async (app) => {
  app.get('/health', async (_request, reply) => {
    let dbOk = false
    try {
      sqlite.prepare('select 1 as ok').get()
      dbOk = true
    } catch (error) {
      app.log.error({ err: error }, 'database health check failed')
    }

    reply.header('cache-control', 'no-store')
    return {
      ok: dbOk,
      db: dbOk ? 'ok' : 'unreachable',
      version: '0.1.0',
      instance: instanceId,
      startedAt,
      uptimeSeconds: Math.round((Date.now() - startedAt) / 1000),
      now: Date.now(),
    }
  })
}
