/**
 * Session runner: builds the web app if needed, then starts the server under
 * `caffeinate` on macOS so the laptop does not sleep mid-session.
 */
import { spawn, spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const webIndex = path.join(root, 'apps', 'web', 'dist', 'index.html')

if (!existsSync(webIndex)) {
  console.log('Web build missing — building…')
  const build = spawnSync('pnpm', ['--filter', '@vtt/web', 'build'], {
    cwd: root,
    stdio: 'inherit',
  })
  if (build.status !== 0) process.exit(build.status ?? 1)
}

const isMac = process.platform === 'darwin'
const command = isMac ? 'caffeinate' : 'pnpm'
const args = isMac
  ? ['-dimsu', 'pnpm', '--filter', '@vtt/server', 'start']
  : ['--filter', '@vtt/server', 'start']

const child = spawn(command, args, { cwd: root, stdio: 'inherit' })

const forward = (signal: NodeJS.Signals) => child.kill(signal)
process.on('SIGINT', () => forward('SIGINT'))
process.on('SIGTERM', () => forward('SIGTERM'))

child.on('exit', (code) => process.exit(code ?? 0))
