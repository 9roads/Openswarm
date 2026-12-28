// Provisioning still shares its instructions contract with the server.
// The stock Git and guest bridge checks run in cli/git_test.go.
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { secretPattern } from '../lib/protocol.ts'

test('provisioning checks the exact README before creating a mission repository', (t) => {
  const temp = mkdtempSync(join(tmpdir(), 'instructions-'))
  t.after(() => rmSync(temp, { recursive: true, force: true }))
  const fixtures = join(temp, 'tracklets', 'fixtures')
  mkdirSync(fixtures, { recursive: true })
  const repo = join(temp, 'tracklets.git')
  const provision = (bytes) => {
    writeFileSync(join(fixtures, 'README.md'), bytes)
    return spawnSync('sh', [join(import.meta.dirname, 'make-instructions.sh'), temp, 'tracklets'], {
      env: { ...process.env, SWARM_MISSIONS: temp },
      encoding: 'utf8',
    })
  }
  const sensitive = [
    'Example only: api_key=placeholder',
    'ACCESS-TOKEN\u00a0:\n"illustration"',
    'password=🔑🔑🔑🔑',
    '-----BEGIN PRIVATE KEY-----',
    'éghp_' + 'a'.repeat(24),
  ]
  for (const text of sensitive) {
    assert.match(text, secretPattern)
    const result = provision(text)
    assert.notEqual(result.status, 0)
    assert.equal(result.stdout, '')
    assert.equal(result.stderr, 'Potential secret in mission instructions\n')
    assert.ok(!existsSync(repo))
  }
  for (const bytes of [
    '',
    '\ufeff\u00a0\u3000\n',
    'text\0',
    Buffer.from([0xed, 0xa0, 0x80]),
    Buffer.from([0xff]),
    'x'.repeat(32 * 1024 + 1),
  ]) {
    assert.notEqual(provision(bytes).status, 0)
    assert.ok(!existsSync(repo))
  }
  const valid = Buffer.alloc(32 * 1024, ' ')
  valid.write('## Mission 🔭\n')
  assert.equal(provision(valid).status, 0)
  assert.deepEqual(execFileSync('git', ['-C', repo, 'show', 'main:README.md']), valid)
})
