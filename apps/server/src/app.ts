import { existsSync } from 'node:fs'
import fastifyCookie from '@fastify/cookie'
import fastifyHelmet from '@fastify/helmet'
import fastifyMultipart from '@fastify/multipart'
import fastifyRateLimit from '@fastify/rate-limit'
import fastifyStatic from '@fastify/static'
import Fastify, { type FastifyInstance } from 'fastify'
import { env } from './env'
import { assetRoutes } from './http/assets'
import { authRoutes } from './http/auth'
import { campaignRoutes } from './http/campaigns'
import { registerErrorHandler } from './http/errors'
import { healthRoutes } from './http/health'
import { joinRoutes } from './http/join'
import { sceneRoutes } from './http/scenes'
import { sessionRoutes } from './http/sessions'
import { turnRoutes } from './http/turn'
import { attachRealtime } from './realtime/io'

const MEGABYTE = 1024 * 1024

export async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify({
    logger: {
      level: env.isProduction ? 'info' : 'debug',
      ...(env.isTest ? { enabled: false } : {}),
    },
    // Caddy runs on loopback; only trust forwarded headers from there.
    trustProxy: 'loopback',
    bodyLimit: 64 * MEGABYTE,
  })

  await app.register(fastifyHelmet, {
    contentSecurityPolicy: env.isProduction
      ? {
          directives: {
            defaultSrc: ["'self'"],
            scriptSrc: ["'self'"],
            styleSrc: ["'self'", "'unsafe-inline'"],
            imgSrc: ["'self'", 'data:', 'blob:'],
            mediaSrc: ["'self'", 'blob:'],
            fontSrc: ["'self'"],
            connectSrc: ["'self'", 'wss:', 'ws:'],
            workerSrc: ["'self'", 'blob:'],
            frameAncestors: ["'none'"],
            baseUri: ["'self'"],
            formAction: ["'self'"],
            objectSrc: ["'none'"],
          },
        }
      : false,
    crossOriginEmbedderPolicy: false,
  })

  await app.register(fastifyCookie, { secret: env.sessionSecret })

  await app.register(fastifyRateLimit, {
    global: true,
    max: env.isTest ? 100_000 : 300,
    timeWindow: '1 minute',
    allowList: [],
  })

  await app.register(fastifyMultipart, {
    limits: { fileSize: 50 * MEGABYTE, files: 1, fields: 10 },
  })

  registerErrorHandler(app)

  await app.register(healthRoutes, { prefix: '/api' })
  await app.register(authRoutes, { prefix: '/api' })
  await app.register(campaignRoutes, { prefix: '/api' })
  await app.register(sceneRoutes, { prefix: '/api' })
  await app.register(assetRoutes, { prefix: '/api' })
  await app.register(sessionRoutes, { prefix: '/api' })
  await app.register(joinRoutes, { prefix: '/api' })
  await app.register(turnRoutes, { prefix: '/api' })

  // Production: serve the built SPA from the same origin (no CORS, no separate web server).
  if (existsSync(env.webDist)) {
    await app.register(fastifyStatic, { root: env.webDist, index: ['index.html'] })

    app.setNotFoundHandler((request, reply) => {
      if (request.url.startsWith('/api') || request.url.startsWith('/socket.io')) {
        return reply.code(404).send({ code: 'not_found', message: 'Not found.' })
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
