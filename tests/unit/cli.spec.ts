import { test } from '@japa/runner'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { participantBinary } from '#tests/helpers/participant_cli'

test.group('Standalone command line', () => {
  test('help works in an empty directory without credentials, Git, the API or a runtime', ({
    assert,
    cleanup,
  }) => {
    const home = mkdtempSync(join(realpathSync(tmpdir()), 'standalone-'))
    cleanup(() => rmSync(home, { recursive: true, force: true }))
    const child = spawnSync(participantBinary(), ['--help', '--json'], {
      cwd: home,
      env: { HOME: home, PATH: '', SWARM_API: 'invalid', MSB_BACKEND: 'unavailable' },
      encoding: 'utf8',
      timeout: 8000,
    })
    assert.equal(child.status, 0, child.stderr)
    const result = JSON.parse(child.stdout)
    assert.equal(result.schemaVersion, 1)
    assert.include(result.usage, 'openswarm')
    assert.include(result.notes.join(' '), 'openswarm decide')
    assert.isFalse(existsSync(join(home, '.local')))
    assert.isFalse(existsSync(join(home, '.openswarm')))
  })
})
