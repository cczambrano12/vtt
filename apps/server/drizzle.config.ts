import { defineConfig } from 'drizzle-kit'
import path from 'node:path'

export default defineConfig({
  dialect: 'sqlite',
  schema: './src/db/schema.ts',
  out: './drizzle',
  dbCredentials: {
    url: path.resolve(process.env.DATA_DIR ?? './data', 'vtt.db'),
  },
  verbose: true,
  strict: true,
})
