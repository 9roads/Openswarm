import { test } from '@japa/runner'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { isIP } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createResolvedAddressGuard } from '@anthropic-ai/sandbox-runtime/dist/sandbox/resolved-address-guard.js'
import ResearchSandbox, { deniedAddresses } from '../../cli/sandbox.js'
import { repository } from '#tests/helpers/participant'
import Workspace from '../../cli/workspace.js'
import { researchLimits, researchPolicy } from '#lib/research_tree'

test.group('Beyond Neptune workspace instructions', () => {
  test('leaves other missions untouched', ({ assert, cleanup }) => {
    const { git, root, exclude, file } = repository(cleanup)
    git.installInstructions('other')
    assert.isFalse(existsSync(file))
    assert.isFalse(existsSync(join(root, 'CLAUDE.md')))
    assert.equal(readFileSync(exclude, 'utf8'), '/scratch/\n')
  })

  test('keeps both guides local across repeated installs', ({ assert, cleanup }) => {
    const { git, root, exclude, file } = repository(cleanup)
    git.installInstructions('beyond-neptune')
    git.installInstructions('beyond-neptune')
    assert.equal(readFileSync(exclude, 'utf8'), '/scratch/\n\n/AGENTS.md\n/CLAUDE.md\n')
    assert.equal(git.run(['status', '--short']), '')
    assert.include(readFileSync(file, 'utf8'), 'git swarm run research/script.py')
    assert.equal(readFileSync(join(root, 'CLAUDE.md'), 'utf8'), '@AGENTS.md\n')
  })

  test('preserves local edits to the instructions', ({ assert, cleanup }) => {
    const { git, file } = repository(cleanup)
    git.installInstructions('beyond-neptune')
    writeFileSync(file, 'personal notes')
    assert.throws(() => git.installInstructions('beyond-neptune'), /Conflicting instructions/)
    assert.equal(readFileSync(file, 'utf8'), 'personal notes')
  })

  test('leaves a conflicting link and its target intact', ({ assert, cleanup }) => {
    const { git, root, file } = repository(cleanup)
    const target = join(root, 'notes')
    writeFileSync(target, 'private')
    symlinkSync(target, file)
    assert.throws(() => git.installInstructions('beyond-neptune'), /Conflicting instructions/)
    assert.equal(readlinkSync(file), target)
    assert.equal(readFileSync(target, 'utf8'), 'private')
  })

  test('refuses peer instructions in research/{$self}')
    .with(['AGENTS.md', 'agents.override.md', 'CLAUDE.md', 'Claude.local.md'])
    .run(({ assert, cleanup }, name) => {
      const { git, root } = repository(cleanup)
      mkdirSync(join(root, 'research'))
      writeFileSync(join(root, 'research', name), 'peer directions')
      git.run(['add', 'research'])
      const tree = git.run(['write-tree']).trim()
      const mission = {
        slug: 'beyond-neptune',
        filePolicy: researchPolicy,
        research: { objectives: [], resources: '', evidence: '', adaptive: false },
        seed: '',
        repo: '',
        url: '',
        files: [],
        artifactPath: null,
        scopes: [],
        draft: {},
      }
      assert.throws(() => git.researchFiles(mission, tree), /cannot supply agent instructions/)
    })
})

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

test.group('Research sandbox', () => {
  test('permits public web traffic to {host} on {port}')
    .with(
      ['files.pythonhosted.org', 'archive.stsci.edu', 'pypi.org'].flatMap((host) =>
        [80, 443].map((port) => ({ host, port }))
      )
    )
    .run(({ assert }, target) => assert.isTrue(ResearchSandbox.publicWeb(target)))

  test('refuses private, literal and invalid destinations such as {$self}')
    .with([
      'localhost',
      'test.localhost',
      'a.local',
      'host.docker.internal',
      'a.lan',
      'nas.home.arpa',
      '127.0.0.1',
      '::1',
      '[::1]',
      '8.8.8.8',
      'local',
      '192.168.1.1',
      'localhost.',
      '1.2.3.4.example.invalid',
      'test.org/path',
      'user@host.org',
      'example.org:443',
      '*.example.org',
      'unknown.123',
    ])
    .run(({ assert }, host) => assert.isFalse(ResearchSandbox.publicWeb({ host, port: 443 })))

  test('refuses port {port} even for a public domain')
    .with([undefined, 0, 22, 8080, 8443].map((port) => ({ port })))
    .run(({ assert }, { port }) =>
      assert.isFalse(ResearchSandbox.publicWeb({ host: 'pypi.org', port }))
    )

  const blocked = [
    '127.0.0.1',
    '::1',
    '169.254.169.254',
    '0.0.0.0',
    '10.0.1.2',
    '172.31.0.1',
    '192.168.1.1',
    '100.64.0.1',
    '::ffff:192.168.2.1',
    'fd00::1',
    'fe80::a',
    '64:ff9b::c0a8:101',
    '2002:c0a8:101::',
    '192.0.0.1',
    '198.18.0.1',
    '8.8.8.8',
  ]
  const policy = { deniedResolvedAddresses: deniedAddresses, localAddresses: () => ['8.8.8.8'] }
  test('refuses a DNS response resolving to {$self}')
    .with(blocked)
    .run(({ assert }, address) => {
      const guard = createResolvedAddressGuard(policy)
      assert.isFalse(guard.permits('public.example.org', address, 443))
    })

  test('filters mixed DNS replies and rejects rebinding to private addresses', async ({
    assert,
  }) => {
    const answers = [...blocked, '1.1.1.1']
    const guard = createResolvedAddressGuard({
      ...policy,
      resolve: (_hostname, _options, done) =>
        done(
          null,
          answers.map((address) => ({ address, family: isIP(address) }))
        ),
    })
    const lookup = () =>
      new Promise((resolve, reject) => {
        guard.lookupFor(443)('public.example.org', { all: true }, (error, addresses) =>
          error ? reject(error) : resolve(addresses)
        )
      })
    assert.deepEqual(await lookup(), [{ address: '1.1.1.1', family: 4 }])
    answers.pop()
    await assert.rejects(lookup, /resolved to/)
  })

  test('rejects invalid entry path {$self}')
    .with([
      '',
      '/research/file.py',
      'check.py',
      '-c',
      'https://example.org/a.py',
      'research/../check.py',
      'research/A1//Check.py',
      'research/.hidden.py',
      'research/script.sh',
      'research/a/b/c/d/file.py',
      'research/x.py\n',
      'research/x.py;ls',
      'research/nul.py',
    ])
    .run(({ assert }, name) => {
      const sandbox = new ResearchSandbox('/worktree', '/state')
      assert.throws(() => sandbox.validate(name), /Use git swarm run/)
    })

  test('requires a single regular Python file in the research tree', ({ assert, cleanup }) => {
    const root = mkdtempSync(join(realpathSync(tmpdir()), 'research-'))
    cleanup(() => rmSync(root, { recursive: true, force: true }))
    const sandbox = new ResearchSandbox(root, join(root, 'state'))
    mkdirSync(join(root, 'research', 'A1'), { recursive: true })
    const script = 'research/A1/Check.py'
    const file = join(root, script)
    writeFileSync(file, '')
    sandbox.validate(script)
    symlinkSync(file, join(root, 'research/link.py'))
    symlinkSync(join(root, 'research/A1'), join(root, 'research/link'))
    assert.throws(() => sandbox.validate('research/link.py'), /without links/)
    assert.throws(() => sandbox.validate('research/link/Check.py'), /without links/)
    writeFileSync(file + '.lock', '')
    assert.throws(() => sandbox.validate(script), /locks/)
    rmSync(file + '.lock')
    writeFileSync(file, Buffer.alloc(researchLimits.text + 1))
    assert.throws(() => sandbox.validate(script), /regular Python/)
    writeFileSync(file, '')
    linkSync(file, join(root, 'hardlink'))
    assert.throws(() => sandbox.validate(script), /without links/)
  })
})
