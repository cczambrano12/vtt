import { defineConfig } from 'vitest/config'

/** Tests for the ops scripts (preflight's STUN/TURN client, backup helpers). */
export default defineConfig({
  test: {
    environment: 'node',
    include: ['scripts/**/*.test.ts'],
  },
})
