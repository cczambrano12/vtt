import { existsSync } from 'node:fs'
import fastifyCookie from '@fastify/cookie'
import fastifyStatic from '@fastify/static'
import Fastify, { type FastifyInstance } from 'fastify'
import { env } from './env'
import { healthRoutes } from './http/health'
import { attachRealtime } from './realtime/io'

export async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify({
    logger: {
      level: env.isProduction ? 'info' : 'debug',
      ...(env.isTest ? { enabled: false } : {}),
    },
    // Caddy runs on loopback; only trust forwarded headers from there.
    trustProxy: 'loopback',
    bodyLimit: 64 * 1024 * 1024,
  })

  await app.register(fastifyCookie, { secret: env.sessionSecret })

  await app.register(healthRoutes, { prefix: '/api' })

  // Production: serve the built SPA from the same origin (no CORS, no separate web server).
  if (existsSync(env.webDist)) {
    await app.register(fastifyStatic, { root: env.webDist, index: ['index.html'] })

    app.setNotFoundHandler((request, reply) => {
      if (request.url.startsWith('/api') || request.url.startsWith('/socket.io')) {
        return reply.code(404).send({ error: 'not_found' })
      }
      return reply.sendFile('index.html')
    })
  }

  attachRealtime(app)

  app.addHook('onClose', async () => {
    app.log.info('server closing')
  })

  return app
}
