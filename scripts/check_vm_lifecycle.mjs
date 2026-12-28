// Opt in on a native host. No API, credentials, Compose services or research files.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { join } from 'node:path'

assert.deepEqual(process.argv.slice(2), ['--vm'], 'Usage: node scripts/check_vm_lifecycle.mjs --vm')
const home = mkdtempSync(join(realpathSync('/tmp'), 'os-life-'))
const command = join(home, 'check')
try {
  execFileSync('sh', ['cli/go.sh', 'test', '-c', '-o', command, '.'], { stdio: 'inherit' })
  execFileSync(command, ['--lifecycle'], {
    env: { HOME: home, PATH: '/usr/bin:/bin' },
    stdio: 'inherit',
    timeout: 360000,
  })
  assert.ok(existsSync(join(home, 'clean')))
} finally {
  if (existsSync(join(home, 'clean')) || !existsSync(join(home, '.openswarm', 'vm')))
    rmSync(home, { recursive: true })
  else console.error('VM cleanup was not confirmed. Kept the isolated test home at', home)
}
