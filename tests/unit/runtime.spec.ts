import { test } from '@japa/runner'
import Runtime from '../helpers/runtime.js'
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test.group('Standalone OpenSwarm runtime preflight', () => {
  test('refuses an ambient {$self} override without exposing its value')
    .with([
      'MSB_BACKEND',
      'MSB_API_KEY',
      'MSB_HOME',
      'MSB_CONFIG_PATH',
      'MSB_PATH',
      'MSB_LIBKRUNFW_PATH',
      'NAPI_RS_NATIVE_LIBRARY_PATH',
    ])
    .run(({ assert, cleanup }, name) => {
      const home = mkdtempSync(join(tmpdir(), 'osrt-'))
      cleanup(() => rmSync(home, { recursive: true, force: true }))
      const value = name === 'MSB_BACKEND' ? 'remote' : 'untrusted-private-setting'
      const result = Runtime.doctor(home, { [name]: value })
      assert.equal(result.status, 1, result.stderr)
      assert.include(result.stderr, name)
      assert.notInclude(result.stdout + result.stderr, value)
      assert.isFalse(existsSync(join(home, '.openswarm', 'vm')))
    })

  test('rejects a redirected runtime home before writing to its target', ({ assert, cleanup }) => {
    const home = mkdtempSync(join(tmpdir(), 'osrt-'))
    cleanup(() => rmSync(home, { recursive: true, force: true }))
    const other = join(home, 'elsewhere')
    mkdirSync(other, { mode: 0o700 })
    symlinkSync(other, join(home, '.openswarm'))
    const result = Runtime.doctor(home)
    assert.equal(result.status, 1, result.stderr)
    assert.include(result.stderr, 'private OpenSwarm state directory')
    assert.isFalse(existsSync(join(other, 'vm')))
  })

  test('rejects an external profile in the managed runtime home', ({ assert, cleanup }) => {
    const home = mkdtempSync(join(tmpdir(), 'osrt-'))
    cleanup(() => rmSync(home, { recursive: true, force: true }))
    const local = join(home, '.openswarm', 'vm')
    mkdirSync(local, { mode: 0o700, recursive: true })
    writeFileSync(join(local, 'config.json'), '{"backend":"remote"}')
    const result = Runtime.doctor(home)
    assert.equal(result.status, 1, result.stderr)
    assert.include(result.stderr, 'without external settings')
    assert.isFalse(existsSync(join(local, 'db')))
  })

  test('reports an unusable socket path before starting a VM', ({ assert, cleanup }) => {
    const home = mkdtempSync(join(tmpdir(), 'oversized-runtime-home-'.repeat(3)))
    cleanup(() => rmSync(home, { recursive: true, force: true }))
    const result = Runtime.doctor(home)
    assert.equal(result.status, 1, result.stderr)
    assert.include(result.stderr, 'shorter private home directory')
    assert.isFalse(existsSync(join(home, '.openswarm', 'vm', 'sandboxes')))
  })
})
