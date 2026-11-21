import { buildApp } from './app'
import { env } from './env'
import { sqlite } from './db/client'
import { runMigrations } from './db/migrate'

const { applied } = runMigrations()
if (applied.length > 0) {
  console.log(`Applied ${applied.length} migration(s): ${applied.join(', ')}`)
}

const app = await buildApp()

const shutdown = async (signal: string) => {
  app.log.info({ signal }, 'shutting down')
  try {
    await app.close()
  } finally {
    sqlite.close()
    process.exit(0)
  }
}

process.once('SIGINT', () => void shutdown('SIGINT'))
process.once('SIGTERM', () => void shutdown('SIGTERM'))

try {
  await app.listen({ host: env.host, port: env.port })
  const local = `http://${env.host}:${env.port}`
  app.log.info(`API   ${local}/api/health`)
  app.log.info(`Public URL ${env.appUrl}`)
  if (!env.isProduction && !env.webDist) {
    app.log.info('Web app: run `pnpm dev` and open http://localhost:5173')
  }
} catch (error) {
  app.log.error(error)
  process.exit(1)
}
