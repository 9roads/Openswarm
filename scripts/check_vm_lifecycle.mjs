// Opt in on a native host. No API, credentials, Compose services or research files.
import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { join } from 'node:path'

assert.deepEqual(process.argv.slice(2), ['--vm'], 'Usage: node scripts/check_vm_lifecycle.mjs --vm')

// Keep the runtime sockets short on macOS and set HOME before loading any SDK code.
const home = mkdtempSync(join(realpathSync('/tmp'), 'os-life-'))
let cleaned = false
try {
  const check = fork(new URL('./research/vm_lifecycle.mjs', import.meta.url), ['--vm'], {
    env: { HOME: home, PATH: '/usr/bin:/bin' },
    execArgv: ['--import=@poppinss/ts-exec'],
    timeout: 240000,
  })
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.once(signal, () => {
      // Let the monitor remove its VM before deleting the private runtime directory.
      if (check.connected) check.send('cancel')
    })
  }
  check.on('message', (message) => {
    cleaned = message === 'clean'
  })
  const [code, signal] = await once(check, 'exit')
  assert.equal(code, 0, 'Lifecycle check failed' + (signal ? ' with ' + signal : ''))
  assert.ok(cleaned)
} finally {
  if (cleaned || !existsSync(join(home, '.openswarm', 'vm'))) rmSync(home, { recursive: true })
  else console.error('VM cleanup was not confirmed. Kept the isolated test home at', home)
}
