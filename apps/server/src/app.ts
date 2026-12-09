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
import { recapRoutes } from './http/recap'
import { rulesRoutes } from './http/rules'
import { totpRoutes } from './http/totp'
import { transferRoutes } from './http/transfer'
import { sessionRoutes } from './http/sessions'
import { turnRoutes } from './http/turn'
import { attachRealtime } from './realtime/io'

const MEGABYTE = 1024 * 1024

/**
 * Same-origin everything. `'self'` covers same-origin WebSockets in current
 * browsers; the explicit `ws(s)://host` keeps older Safari happy. Inline style
 * *attributes* are allowed (React `style={}`), inline style *elements* and all
 * inline or eval'd script are not. No third-party origins at all (NFR-6).
 */
export function cspDirectives(): Record<string, string[]> {
  const socket = `${env.publicHttps ? 'wss' : 'ws'}://${env.publicHost}`
  return {
    defaultSrc: ["'self'"],
    scriptSrc: ["'self'"],
    styleSrc: ["'self'"],
    styleSrcAttr: ["'unsafe-inline'"],
    imgSrc: ["'self'", 'data:', 'blob:'],
    mediaSrc: ["'self'", 'blob:'],
    fontSrc: ["'self'"],
    connectSrc: ["'self'", socket],
    workerSrc: ["'self'", 'blob:'],
    frameAncestors: ["'none'"],
    baseUri: ["'self'"],
    formAction: ["'self'"],
    objectSrc: ["'none'"],
    ...(env.publicHttps ? { upgradeInsecureRequests: [] } : {}),
  }
}

export async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify({
    logger: {
      level: env.isProduction ? 'info' : 'debug',
      ...(env.isTest ? { enabled: false } : {}),
    },
    // cloudflared connects over loopback; only trust forwarded headers from there.
    trustProxy: 'loopback',
    bodyLimit: 64 * MEGABYTE,
  })

  await app.register(fastifyHelmet, {
    // Vite's dev server needs inline scripts and HMR sockets; CSP is a
    // production concern and is exercised by the E2E run.
    contentSecurityPolicy: env.isProduction
      ? { useDefaults: false, directives: cspDirectives() }
      : false,
    // The tunnel adds no security headers, so the app sends HSTS itself, but only
    // when the public URL is HTTPS: a plain-HTTP LAN or E2E run must not get it.
    hsts: env.publicHttps ? { maxAge: 31_536_000, includeSubDomains: false } : false,
    // Helmet's defaults already send nosniff and Referrer-Policy: no-referrer.
    crossOriginEmbedderPolicy: false,
  })

  // Screen share needs display-capture; nothing else is used.
  app.addHook('onSend', async (_request, reply) => {
    reply.header(
      'permissions-policy',
      'camera=(), microphone=(), geolocation=(), display-capture=(self)',
    )
  })

  await app.register(fastifyCookie, { secret: env.sessionSecret })

  await app.register(fastifyRateLimit, {
    global: true,
    max: env.isTest ? 100_000 : 300,
    timeWindow: '1 minute',
    allowList: env.rateLimitExemptLoopback ? ['127.0.0.1', '::1', '::ffff:127.0.0.1'] : [],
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
  await app.register(recapRoutes, { prefix: '/api' })
  await app.register(transferRoutes, { prefix: '/api' })
  await app.register(totpRoutes, { prefix: '/api' })
  await app.register(joinRoutes, { prefix: '/api' })
  await app.register(turnRoutes, { prefix: '/api' })
  await app.register(rulesRoutes, { prefix: '/api' })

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
