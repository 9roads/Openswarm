// Test-only preload for the reviewed, loopback pilot and research contracts.
// Use the installed SDK's offline option builders. No VM, process from a
// participant checkout, credential, or arbitrary shell command is permitted.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  writeFileSync,
} from 'node:fs'
import { createRequire, registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, dirname, join, relative } from 'node:path'
import { pathToFileURL } from 'node:url'

const home = realpathSync(process.env.HOME)
const prefix = dirname(home)
assert.match(process.env.SWARM_API ?? '', /^http:\/\/127\.0\.0\.1:[0-9]+$/)
assert.equal(process.cwd(), home)
assert.equal(process.env.HOME, home)
assert.match(basename(home), /^[a-z]+$/)
assert.match(basename(prefix), /^swarm-(proof|research)-[a-zA-Z0-9]{6}$/)
assert.ok([realpathSync('/tmp'), realpathSync(tmpdir())].includes(dirname(prefix)))
assert.equal(process.argv[1], join(prefix, 'bin/openswarm'))
const entry = realpathSync(process.argv[1])
assert.match(
  relative(prefix, entry),
  /^share\/openswarm\/releases\/cli-[\w.-]+\/cli\/openswarm\.js$/
)
const cli = dirname(entry)
const { imageEnvironment, imageRuntime } = await import(pathToFileURL(join(cli, 'native.js')).href)
const { SandboxBuilder, ExecOptionsBuilder, SandboxNotFoundError } = await import(
  createRequire(entry).resolve('microsandbox')
)

registerHooks({
  resolve(specifier, context, next) {
    if (
      specifier === './runtime.js' &&
      context.parentURL?.startsWith(pathToFileURL(cli + '/').href)
    )
      return { shortCircuit: true, url: import.meta.url }
    return next(specifier, context)
  },
})

// Some Git installations lack /usr/bin/git-lfs. Point only its filter at the
// trusted test installation, keeping the on-disk guest config identical.
const lfs = !existsSync('/usr/bin/git-lfs')
  ? execFileSync('/usr/bin/which', ['git-lfs'], {
      env: { PATH: process.env.PATH },
      encoding: 'utf8',
    }).trim()
  : '/usr/bin/git-lfs'
assert.match(lfs, /^\/[a-zA-Z0-9._/-]+\/git-lfs$/)
const disks = join(home, 'fixture')
const index = /^\/work\/homes\/[a-f0-9-]{36}\/swarm-index-[a-f0-9-]{36}$/
const oid = '[0-9a-f]{40}'
const externalGit = [
  /^add (?:-A|-- (?:swarm.json (?:track.json|grid.json evidence.json)|data\/survey\/field-17.fits))$/,
  /^commit -qm [\w .-]{1,120}$/,
  new RegExp('^rev-parse (?:HEAD\\^?|refs/swarm/local/[a-f0-9-]{36}|' + oid + ')$'),
  /^(?:show|cat-file -s) HEAD:(?:data\/survey\/field-17.fits|evidence.json)$/,
  /^(?:ls-files|rev-list --parents -1 HEAD)$/,
  /^(?:config --local --list|status --porcelain|ls-tree --name-only HEAD|for-each-ref --format=%\(objectname\) refs\/swarm\/local)$/,
]
function reviewedExec([program, ...args], path) {
  switch (program) {
    case 'git':
      assert.ok(args.every((a) => /^[\w ./:^%=()-]+$/.test(a)))
      assert.ok(
        externalGit.some((rule) => rule.test(args.join(' '))),
        'Unreviewed fixture Git command'
      )
      return ['/usr/bin/git', ...args]
    case 'rm':
      assert.deepEqual(args, ['observation.json'])
      return ['/bin/rm', ...args]
    case 'sha256sum':
      assert.deepEqual(args, ['scratch/download.bin'])
      return [process.platform === 'darwin' ? '/sbin/sha256sum' : '/usr/bin/sha256sum', ...args]
    case 'mv': {
      if (args[0] === 'scratch/oversized.bin') {
        assert.deepEqual(args, ['scratch/oversized.bin', 'evidence.json'])
        return ['/bin/mv', ...args]
      }
      const [cache, hold] = args.toSorted()
      assert.match(
        cache,
        /^\/work\/repo\/\.git\/lfs\/objects\/[a-f0-9]{2}\/[a-f0-9]{2}\/[a-f0-9]{64}$/
      )
      assert.equal(hold, cache + '.hold')
      assert.equal(args.length, 2)
      return ['/bin/mv', ...args.map(path)]
    }
    default:
      assert.fail('Only reviewed contract calls can use the SDK fixture')
  }
}

function command(argv, path) {
  const [cmd, ...args] = argv
  switch (cmd) {
    case '/usr/bin/timeout':
      assert.deepEqual(args.slice(0, 3), ['-k', '2s', '--'])
      assert.match(args[3], /^\d+s$/)
      return reviewedExec(args.slice(4), path)
    case '/usr/bin/git':
      assert.deepEqual(args.splice(0, 10), [
        '-c',
        'core.hooksPath=/dev/null',
        '-c',
        'core.fsmonitor=false',
        '-c',
        'credential.helper=',
        '-c',
        'protocol.allow=never',
        '-c',
        'submodule.recurse=false',
      ])
      if (args[0] === 'config') {
        assert.deepEqual(args, ['config', '--local', '--get', 'user.name'])
      } else if (args[0] === 'diff') {
        assert.match(args[3], /^[0-9a-f]{40}$/)
        assert.deepEqual(args, ['diff', '--no-ext-diff', '--no-textconv', args[3], '--'])
      } else
        assert.match(
          args[0],
          /^(rev-parse|rev-list|ls-files|ls-tree|cat-file|status|merge-base|update-ref|commit-tree|hash-object|read-tree|update-index|write-tree)$/
        )
      return argv
    case '/usr/bin/git-lfs':
      assert.deepEqual(args, ['version'])
      if (process.env.POINT === 'no-lfs') throw new Error('Simulated missing Git LFS')
      return [lfs, 'version']
    case '/bin/rm':
      assert.match(args[2], index)
      assert.deepEqual(args, ['-f', '--', args[2]])
      return [cmd, '-f', '--', path(args[2])]
    default: {
      assert.equal(cmd, '/opt/openswarm/bin/python3')
      const [helper, operation, ...params] = args.slice(2)
      assert.deepEqual(args.slice(0, 2), ['-I', '-B'])
      switch (helper) {
        case '/opt/openswarm/git_workspace.py':
          assert.match(operation, /^(init|check|probe|snapshot|draft|inspect)$/)
          params.splice(0, 3, ...params.map(path))
          break
        case '/opt/openswarm/git_bridge.py':
          assert.match(operation, /^(fetch|push)$/)
          assert.match(params[0], /^[a-f0-9]{40}$/)
          assert.match(params[1], /^refs\/[a-z0-9/-]+$/)
          break
        case '/opt/openswarm/transfer.py':
          assert.match(operation, /^(read|probe|receive)$/)
          params[0] = path(params[0])
          break
        case '/opt/openswarm/files.py': {
          assert.match(operation, /^(read|ls|write|edit|clean|patch)$/)
          const fields = JSON.parse(params[0])
          fields.root = path(fields.root)
          fields.home = path(fields.home)
          params[0] = JSON.stringify(fields)
          break
        }
        default:
          assert.fail('Unreviewed Python helper')
      }
      return ['python3', '-I', '-B', join(cli, basename(helper)), operation, ...params]
    }
  }
}

function stream({ cwd, args, stdin, user, timeoutMs }, disk) {
  const path = (value) => {
    assert.match(value, /^\/work(?:\/[a-zA-Z0-9._-]+)*$/)
    assert.ok(!value.split('/').includes('..'))
    return join(disk, value)
  }
  assert.equal(user, '1000:1000')
  assert.deepEqual(args.splice(0, 2), ['-i', '--'])
  const env = {}
  while (/^[A-Z_]+=/.test(args[0])) {
    const [key, value] = args.shift().split('=')
    assert.match(
      key,
      /^(HOME|PATH|LANG|GIT_TERMINAL_PROMPT|GIT_CONFIG_GLOBAL|GIT_CONFIG_NOSYSTEM|GIT_NO_REPLACE_OBJECTS|GIT_LFS_SKIP_SMUDGE|GIT_ALLOW_PROTOCOL|GIT_INDEX_FILE)$/
    )
    env[key] = value
  }
  env.HOME = path(env.HOME)
  env.PATH = '/usr/bin:/bin:/sbin'
  if (lfs !== '/usr/bin/git-lfs') {
    env.GIT_CONFIG_COUNT = '1'
    env.GIT_CONFIG_KEY_0 = 'filter.lfs.process'
    env.GIT_CONFIG_VALUE_0 = lfs + ' filter-process --skip'
  }
  if (env.GIT_INDEX_FILE) {
    assert.match(env.GIT_INDEX_FILE, index)
    env.GIT_INDEX_FILE = path(env.GIT_INDEX_FILE)
  }
  const [program, ...params] = command(args, path)
  const child = spawn(program, params, { cwd: path(cwd), env, timeout: timeoutMs })
  const closed = once(child, 'close')
  const stderr = []
  child.stderr.on('data', (data) => stderr.push(data))
  child.stdin.on('error', () => {})
  if (stdin.kind !== 'pipe')
    child.stdin.end(stdin.kind === 'bytes' ? Buffer.from(stdin.data) : undefined)
  return {
    async takeStdin() {
      assert.equal(stdin.kind, 'pipe')
      return {
        write(data) {
          return new Promise((resolve, reject) =>
            child.stdin.write(Buffer.from(data), (err) => (err ? reject(err) : resolve()))
          )
        },
        async close() {
          child.stdin.end()
        },
      }
    },
    async signal(signal) {
      child.kill(signal)
    },
    async kill() {
      child.kill('SIGKILL')
      await closed
    },
    async wait() {
      child.stdout.resume()
      const [code] = await closed
      return { success: code === 0 }
    },
    async *[Symbol.asyncIterator]() {
      for await (const data of child.stdout) yield { kind: 'stdout', data }
      const [code] = await closed
      yield { kind: 'stderr', data: Buffer.concat(stderr) }
      yield { kind: 'exited', code: code ?? 1 }
    },
  }
}

class FixtureVm {
  contextKind = 'local'
  constructor(name, spec) {
    assert.match(name, /^os-[a-f0-9]{24}$/)
    this.name = name
    this.disk = join(disks, name)
    this.file = join(this.disk, 'state')
    if (spec) {
      mkdirSync(this.disk)
      // Normalize the builder's fields the same way as the local SDK.
      assert.equal(spec.network.maxTcpConnections, null)
      delete spec.network.maxTcpConnections
      spec.network.maxConnections = null
      assert.equal(spec.pullPolicy, 'IfMissing')
      spec.pullPolicy = 'if-missing'
      assert.equal(spec.runtime.user, '1000:1000')
      spec.runtime = structuredClone(imageRuntime)
      spec.env = structuredClone(imageEnvironment)
      spec.rlimits = []
      this.save({ id: randomUUID(), spec, status: 'running' })
    }
    if (!existsSync(this.file)) throw new SandboxNotFoundError(name)
    this.id = this.record.id
  }
  get record() {
    return JSON.parse(readFileSync(this.file, 'utf8'))
  }
  save(record) {
    const next = this.file + '-' + randomUUID()
    writeFileSync(next, JSON.stringify({ ...record, updatedAt: new Date().toISOString() }))
    renameSync(next, this.file)
  }
  async status() {
    return this.record.status
  }
  async info() {
    return this.record
  }
  async stopWithTimeout() {
    this.save({ ...this.record, status: 'stopped' })
  }
  async metrics() {
    return {}
  }
  async storageUsage() {
    return {}
  }
  async config() {
    return { name: this.name, kind: 'local', unavailable: [], redacted: [], spec: this.record.spec }
  }
  async execWith(program, configure) {
    assert.equal(program, '/usr/local/bin/python3')
    const { user, cwd, args } = configure(new ExecOptionsBuilder()).build()
    assert.equal(user, '1000:1000')
    assert.equal(cwd, '/')
    assert.deepEqual(args.slice(0, 2), ['-ISB', '-c'])
    const { resources, image } = this.record.spec
    return {
      success: true,
      stdout: () =>
        JSON.stringify([
          1000,
          1000,
          resources.cpus,
          resources.memoryMib * 1024,
          image.Oci.rootDisk.sizeMib * 1024 ** 2,
        ]),
    }
  }
  async execStreamWith(program, configure) {
    assert.equal(program, '/usr/bin/env')
    return stream(configure(new ExecOptionsBuilder()).build(), this.disk)
  }
}

export default class FixtureRuntime {
  image = 'docker.io/library/python@sha256:' + 'b'.repeat(64)
  fingerprint = 'c'.repeat(64)
  context = { kind: 'local' }
  async ready() {
    mkdirSync(disks, { recursive: true, mode: 0o700 })
    return this
  }
  checkHost() {}
  checkDisk() {}
  async verify(vm) {
    assert.equal(realpathSync(vm.disk), vm.disk)
  }
  async provision(vm) {
    for (const dir of ['work/attempts', 'work/fetches', 'work/homes'])
      mkdirSync(join(vm.disk, dir), { recursive: true })
  }
  async list() {
    return { sandboxes: readdirSync(disks).map((name) => new FixtureVm(name)) }
  }
  async get(name) {
    return new FixtureVm(name)
  }
  builder(name) {
    const builder = SandboxBuilder(name)
    Object.defineProperty(builder, 'create', {
      value: async () => new FixtureVm(name, structuredClone(await builder.build())),
    })
    return builder
  }
  async startDetached(name) {
    const vm = new FixtureVm(name)
    vm.save({ ...vm.record, status: 'running' })
    return vm
  }
}
