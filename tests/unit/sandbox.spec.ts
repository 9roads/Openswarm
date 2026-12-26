import { test } from '@japa/runner'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Workspace from '../../cli/workspace.js'

test.group('Investigation checkout', () => {
  test('an exited process leaves its checkout available to the next caller', ({
    assert,
    cleanup,
  }) => {
    const dir = mkdtempSync(join(tmpdir(), 'checkout-'))
    cleanup(() => rmSync(dir, { recursive: true, force: true }))
    const path = join(dir, 'attempt')
    mkdirSync(path)
    const child = spawnSync(process.execPath, ['--version'])
    assert.equal(child.status, 0)
    writeFileSync(join(path, child.pid + '-' + randomUUID()), '')
    const release = Workspace.lockCheckout(path)
    release()
    assert.isFalse(existsSync(path))
  })

  test('late cleanup cannot release a replacement lock', ({ assert, cleanup }) => {
    const dir = mkdtempSync(join(tmpdir(), 'checkout-'))
    cleanup(() => rmSync(dir, { recursive: true, force: true }))
    const path = join(dir, 'attempt')
    const release = Workspace.lockCheckout(path)
    renameSync(path, path + '-old')
    const finish = Workspace.lockCheckout(path)
    release()
    assert.throws(() => Workspace.lockCheckout(path), /checkout in progress/)
    finish()
    const retry = Workspace.lockCheckout(path)
    retry()
  })
})
