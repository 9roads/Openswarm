import { test } from '@japa/runner'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { basename, join } from 'node:path'
import Installation from '#tests/helpers/installation'
import { digest } from '#lib/protocol'
import participant from '#config/participant'
import Distribution, { targets } from '../../cli/distribution.js'

test.group('Standalone OpenSwarm installation', () => {
  test('a failed release check leaves only the working download available', ({
    cleanup,
    assert,
  }) => {
    const fixture = new Installation(cleanup)
    const active = basename(fixture.release)
    assert.throws(
      () => fixture.rebuild((guide) => guide.replace('{{installer}}', 'invalid')),
      /Digest mismatch for install.mjs/
    )
    assert.sameMembers(readdirSync(fixture.base), ['current.json', active])
    assert.deepEqual(JSON.parse(readFileSync(join(fixture.base, 'current.json'), 'utf8')), {
      release: active,
    })
    assert.equal(new Distribution(fixture.base).verify(active), active)
  })

  test('the download pointer selects the newly verified release', ({ cleanup, assert }) => {
    const fixture = new Installation(cleanup)
    fixture.rebuild((guide) => guide + '\n')
    const { release } = JSON.parse(readFileSync(join(fixture.base, 'current.json'), 'utf8'))
    assert.notEqual(release, basename(fixture.release))
    assert.equal(new Distribution(fixture.base).verify(release), release)
  })

  test('a successful build removes the superseded download', ({ cleanup, assert }) => {
    const fixture = new Installation(cleanup)
    fixture.rebuild((guide) => guide + '\n')
    const { release } = JSON.parse(readFileSync(join(fixture.base, 'current.json'), 'utf8'))
    assert.sameMembers(readdirSync(fixture.base), ['current.json', release])
  })

  test('the standalone installer leaves research instructions to the mission', ({
    cleanup,
    assert,
  }) => {
    const target = new Installation(cleanup).installLocalRelease()
    assert.isFalse(existsSync(join(target, 'cli/beyond-neptune.md')))
    const skill = readFileSync(join(target, 'openswarm/SKILL.md'), 'utf8')
    assert.include(skill, 'openswarm mission readme')
    assert.notInclude(skill, 'beyond-neptune')
  })

  test('bootstrap refuses public HTTP before attempting a download', ({ cleanup, assert }) => {
    const fixture = new Installation(cleanup)
    const result = fixture.bootstrap('http://swarm.invalid')
    assert.equal(result.status, 1)
    assert.include(result.stderr, 'Expected an HTTPS release URL or a loopback pilot')
    assert.isFalse(existsSync(fixture.current))
  })

  test('a broken {file} download is rejected before activation')
    .with([{ file: 'manifest.json' }, { file: 'SKILL.md' }, { file: 'install.mjs' }])
    .run(({ cleanup, assert }, { file }) => {
      const fixture = new Installation(cleanup)
      writeFileSync(join(fixture.release, file), 'corrupt')
      const result = fixture.install()
      assert.equal(result.status, 1)
      assert.include(result.stderr, 'Digest mismatch for ' + file)
      assert.isFalse(existsSync(fixture.current))
    })

  test('a damaged platform archive is rejected before unpacking', ({ cleanup, assert }) => {
    const fixture = new Installation(cleanup)
    writeFileSync(join(fixture.release, 'openswarm-' + fixture.platform + '.json.gz'), 'corrupt')
    const result = fixture.install()
    assert.equal(result.status, 1)
    assert.include(result.stderr, 'Invalid OpenSwarm archive digest')
    assert.isFalse(existsSync(fixture.current))
  })

  test('a checksummed bundle cannot write outside its private staging directory', ({
    cleanup,
    assert,
  }) => {
    const fixture = new Installation(cleanup)
    fixture.addUnsafePath()
    const result = fixture.install()
    assert.equal(result.status, 1)
    assert.include(result.stderr, 'Unsafe path in OpenSwarm archive')
    assert.isFalse(existsSync(join(fixture.home, '.local/share/openswarm/outside')))
  })

  test('a native digest mismatch leaves the previous release active', ({ cleanup, assert }) => {
    const fixture = new Installation(cleanup)
    const previous = join(fixture.home, '.local/share/openswarm/releases/previous')
    mkdirSync(previous, { recursive: true, mode: 0o700 })
    symlinkSync(previous, fixture.current)
    const result = fixture.installWithBrokenRuntime()
    assert.equal(result.status, 1)
    assert.include(result.stderr, 'Invalid Microsandbox binary')
    assert.equal(readlinkSync(fixture.current), previous)
  })

  test('a repeat uses the same verified release without reacquiring native files', ({
    cleanup,
    assert,
  }) => {
    const fixture = new Installation(cleanup)
    fixture.includeRuntime()
    const first = fixture.install()
    assert.equal(first.status, 0, first.stderr)
    const previous = readlinkSync(fixture.current)
    const repeat = fixture.installWithBrokenRuntime()
    assert.equal(repeat.status, 0, repeat.stderr)
    assert.equal(readlinkSync(fixture.current), previous)
    assert.equal(repeat.stdout, first.stdout)
  })

  test('an agent cannot reuse a local installation that skipped setup', ({ cleanup, assert }) => {
    const fixture = new Installation(cleanup)
    const previous = fixture.installLocalRelease()
    const repeat = fixture.installWithBrokenRuntime('codex')
    assert.equal(repeat.status, 1)
    assert.include(repeat.stderr, 'Invalid Microsandbox binary')
    assert.equal(readlinkSync(fixture.current), previous)
    assert.throws(() => readlinkSync(join(fixture.home, '.agents/skills/openswarm')), /ENOENT/)
  })

  test('a repeat refuses to take over an unrelated agent skill', ({ cleanup, assert }) => {
    const fixture = new Installation(cleanup)
    const previous = fixture.installLocalRelease()
    const skill = join(fixture.home, '.claude/skills/openswarm')
    mkdirSync(join(fixture.home, '.claude/skills'), { recursive: true })
    symlinkSync(fixture.home, skill)
    const repeat = fixture.installWithBrokenRuntime('claude')
    assert.equal(repeat.status, 1)
    assert.include(repeat.stderr, 'Refusing to replace unrelated installation')
    assert.equal(readlinkSync(skill), fixture.home)
    assert.equal(readlinkSync(fixture.current), previous)
  })

  test('a repeat replaces a modified launcher without executing it', ({ cleanup, assert }) => {
    const fixture = new Installation(cleanup)
    const previous = fixture.installLocalRelease()
    const marker = join(fixture.home, 'executed')
    const launcher = join(fixture.bin, 'openswarm')
    const verified = readFileSync(launcher)
    writeFileSync(
      launcher,
      `import fs from 'node:fs'; fs.writeFileSync(${JSON.stringify(marker)}, '')`
    )
    const repeat = fixture.install()
    assert.equal(repeat.status, 0, repeat.stderr)
    assert.isFalse(existsSync(marker))
    assert.notEqual(readlinkSync(fixture.current), previous)
    assert.deepEqual(readFileSync(launcher), verified)
  })

  test('a repeat cannot reuse a release with a changed or unexpected {$self}')
    .with([
      'openswarm/SKILL.md',
      'cli/package.json',
      'node_modules/microsandbox/package.json',
      'release.json',
    ])
    .run(({ cleanup, assert }, file) => {
      const fixture = new Installation(cleanup)
      const previous = fixture.installLocalRelease()
      writeFileSync(join(previous, file), 'corrupt', { mode: 0o600 })
      const repeat = fixture.installWithBrokenRuntime()
      assert.equal(repeat.status, 1)
      assert.include(repeat.stderr, 'Invalid Microsandbox binary')
      assert.equal(readlinkSync(fixture.current), previous)
    })

  test('a repeat rejects an SDK directory replaced by a link to identical files', ({
    cleanup,
    assert,
  }) => {
    const fixture = new Installation(cleanup)
    const previous = fixture.installLocalRelease()
    const sdk = join(previous, 'node_modules/microsandbox')
    const other = join(fixture.home, 'sdk')
    renameSync(sdk, other)
    symlinkSync(other, sdk)
    const repeat = fixture.installWithBrokenRuntime()
    assert.equal(repeat.status, 1)
    assert.include(repeat.stderr, 'Invalid Microsandbox binary')
    assert.equal(readlinkSync(fixture.current), previous)
  })

  test('a repeat detects a changed runtime even with an intact release receipt', ({
    cleanup,
    assert,
  }) => {
    const fixture = new Installation(cleanup)
    const previous = fixture.installLocalRelease()
    writeFileSync(join(previous, fixture.runtime, 'bin/msb'), 'corrupt')
    const repeat = fixture.installWithBrokenRuntime()
    assert.equal(repeat.status, 1)
    assert.include(repeat.stderr, 'Invalid Microsandbox binary')
    assert.equal(readlinkSync(fixture.current), previous)
  })

  test('an unrelated executable is left untouched', ({ cleanup, assert }) => {
    const fixture = new Installation(cleanup)
    const command = join(fixture.bin, 'openswarm')
    writeFileSync(command, 'user command')
    const result = fixture.install()
    assert.equal(result.status, 1)
    assert.include(result.stderr, 'Refusing to replace unrelated installation')
    assert.equal(readFileSync(command, 'utf8'), 'user command')
    assert.isFalse(existsSync(fixture.current))
  })

  test('the standalone executable reports its version outside a Git checkout', ({
    cleanup,
    assert,
  }) => {
    const fixture = new Installation(cleanup)
    fixture.includeRuntime()
    const result = fixture.install()
    assert.equal(result.status, 0, result.stderr)
    const version = fixture.command('--version')
    assert.equal(version.status, 0, version.stderr)
    assert.isString(JSON.parse(version.stdout).version)
  })

  test('doctor refuses altered firmware in an activated release', ({ cleanup, assert }) => {
    const fixture = new Installation(cleanup)
    fixture.includeRuntime()
    const result = fixture.install()
    assert.equal(result.status, 0, result.stderr)
    const file = process.platform === 'darwin' ? 'libkrunfw.5.dylib' : 'libkrunfw.so.5.6.1'
    writeFileSync(join(fixture.current, fixture.runtime, 'lib', file), 'corrupt')
    const doctor = fixture.command('doctor')
    assert.equal(doctor.status, 1)
    assert.include(doctor.stderr, 'runtime digest mismatch')
  })
})

test.group('Participant downloads', () => {
  const base = '/openswarm/' + participant.release + '/'

  test('the download manifest names only the active release', async ({ client }) => {
    const current = await client.get('/openswarm/current.json').redirects(0)
    current.assertStatus(200)
    current.assertBody({ release: participant.release })
  })

  test('the remote installer offers all three preview targets', async ({ client, assert }) => {
    const manifest = await client.get(base + 'manifest.json').redirects(0)
    manifest.assertStatus(200)
    assert.isFalse(manifest.body().pilot)
    assert.sameMembers(Object.keys(manifest.body().platforms), [
      'darwin-arm64',
      'linux-arm64-gnu',
      'linux-x64-gnu',
    ])
  })

  test('the versioned instructions are served intact on the configured origin', async ({
    client,
    assert,
    route,
  }) => {
    const response = await client.get(base + 'join.txt').redirects(0)
    response.assertStatus(200)
    assert.equal(response.type(), 'text/plain')
    const instructions = response.text()
    assert.equal(digest(instructions), participant.release)
    assert.notMatch(instructions, /https?:\/\//i)
    assert.include(
      instructions,
      'Use the origin of this join.txt URL (scheme, host and port) for SWARM_API'
    )
    assert.include(instructions, route('beyond-neptune') + ' on that origin')
    assert.include(instructions, 'openswarm mission readme')
    assert.include(instructions, 'openswarm decide --json as a separate step')
    assert.include(instructions, 'Read the board and consider the suggestion')
  })

  test('the instructions pin the exact bytes of {$self}')
    .with(['SKILL.md', 'install.mjs', 'manifest.json'])
    .run(async ({ client, assert }, name) => {
      const joinFile = await client.get(base + 'join.txt').redirects(0)
      const download = await client.get(base + name).redirects(0)
      download.assertStatus(200)
      assert.include(joinFile.text(), digest(download.text()) + '  ' + name)
    })

  test('the downloaded skill covers decision, recovery and independent verification', async ({
    client,
    assert,
  }) => {
    const file = await client.get(base + 'SKILL.md').redirects(0)
    const skill = file.text()
    assert.include(skill, 'openswarm workspace --json')
    assert.include(skill, 'openswarm login')
    assert.include(skill, 'openswarm join "$SLUG"')
    assert.include(skill, 'openswarm decide --json')
    assert.include(skill, 'openswarm mission readme')
    assert.include(skill, 'openswarm vm stop')
    assert.include(skill, 'openswarm vm start')
    assert.include(skill, 'openswarm --attempt "$ID" recover "$OP_ID"')
    assert.include(skill, "another account's exact result with the original inputs")
  })

  test('the {$self} download uses a platform-neutral gzip header')
    .with(targets)
    .run(async ({ client, assert }, platform) => {
      const archive = await client.get(base + 'openswarm-' + platform + '.json.gz').redirects(0)
      archive.assertStatus(200)
      assert.equal(archive.body()[9], 0xff)
    })

  test('the {$self} archive matches the pinned manifest')
    .with(targets)
    .run(async ({ client, assert }, platform) => {
      const response = await client.get(base + 'manifest.json').redirects(0)
      response.assertStatus(200)
      const { version, platforms } = response.body()
      assert.equal(version, 1)
      const { file, sha256 } = platforms[platform]
      assert.match(platform, /^[a-z0-9-]+$/)
      assert.equal(file, 'openswarm-' + platform + '.json.gz')
      const archive = await client.get(base + file).redirects(0)
      archive.assertStatus(200)
      assert.equal(digest(archive.body()), sha256)
    })
})
