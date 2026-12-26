import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import {
  accessSync,
  constants,
  createReadStream,
  lstatSync,
  readFileSync,
  realpathSync,
  statfsSync,
} from 'node:fs'
import { homedir, release as kernelRelease, totalmem } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { LocalContext, resolveRuntime, resolveRuntimeVersion, type Sandbox } from 'microsandbox'
import { digest } from '../lib/protocol.js'
import { credentialHelper, helpers, native, sdkVersion } from './native.js'
import { State } from './workspace.js'

const platform = [
  process.platform,
  process.arch,
  ...(process.platform === 'linux' ? ['gnu'] : []),
].join('-')
const mib = 1024 ** 2

// Architecture-specific manifest IDs for the official 3.13.14-slim-trixie image.
// The actual guest executable versions are recorded separately on provisioning.
const images = {
  arm64: '8c5de2243cba89f49a93e05cacb78e27058bcaa69c148baac127005da03af39e',
  x64: '69e18bd8d831d88e0ef70239dc7771ab7c28bc296ae78ac75cde71e60aa4434f',
}
const python = '3.13.14'
const uv = '0.12.2'

export default class ResearchRuntime {
  readonly home = join(realpathSync(homedir()), '.openswarm', 'vm')

  get image() {
    this.#platform()
    return 'docker.io/library/python@sha256:' + images[process.arch as keyof typeof images]
  }

  #platform() {
    if (!Object.hasOwn(native, platform) || /microsoft/i.test(kernelRelease()))
      throw new Error('Use Apple silicon macOS or native Linux on arm64 or x64 with KVM')
    if (!process.versions.node.startsWith('24.')) throw new Error('Install Node.js 24')
    if (process.getuid?.() === 0) throw new Error('Use a regular user account for research')
    if (
      process.platform === 'linux' &&
      !(process.report.getReport() as { header: { glibcVersionRuntime?: string } }).header
        .glibcVersionRuntime
    )
      throw new Error('The local VM requires glibc on Linux')
  }

  // This is also the path to a local stop. Never require free space, a login
  // or a working keychain just to look up or shut down an existing VM.
  async ready() {
    this.#platform()
    const modules = fileURLToPath(new URL('../../', import.meta.resolve('microsandbox')))
    const target = native[platform as keyof typeof native]
    const bundle = join(modules, '@superradcompany', 'microsandbox-' + platform)
    const paths = {
      MSB_HOME: this.home,
      MSB_CONFIG_PATH: join(this.home, 'config.json'),
      MSB_BACKEND: 'local',
      MSB_PATH: join(bundle, 'bin', 'msb'),
      MSB_LIBKRUNFW_PATH: join(
        bundle,
        'lib',
        process.platform === 'darwin' ? 'libkrunfw.5.dylib' : 'libkrunfw.so.5.6.1'
      ),
      NAPI_RS_NATIVE_LIBRARY_PATH: join(bundle, 'microsandbox.' + platform + '.node'),
    }
    for (const [name, value] of Object.entries(process.env)) {
      if (/^(MSB_|NAPI_RS_)/.test(name) && value !== paths[name as keyof typeof paths])
        throw new Error('Unset the conflicting ' + name + ' setting before using a local VM')
    }
    for (const [name, hash] of Object.entries(target)) {
      const file = join(bundle, name)
      const stat = lstatSync(file, { throwIfNoEntry: false })
      if (!stat?.isFile() || stat.size > 80 * mib || realpathSync(file) !== file)
        throw new Error('Missing or unsafe Microsandbox runtime. Reinstall OpenSwarm.')
      const actual = createHash('sha256')
      for await (const chunk of createReadStream(file, { highWaterMark: mib })) actual.update(chunk)
      if (actual.digest('hex') !== hash)
        throw new Error('Microsandbox runtime digest mismatch. Reinstall OpenSwarm.')
    }
    accessSync(paths.MSB_PATH, constants.X_OK)
    State.privateDirectory(dirname(this.home))
    State.privateDirectory(this.home)
    if (lstatSync(paths.MSB_CONFIG_PATH, { throwIfNoEntry: false }))
      throw new Error('Use a private OpenSwarm runtime directory without external settings')

    // This is a standalone, one-command process. The host API client has
    // already resolved its origin and grant. The full SDK inherits the calling
    // process environment when it launches a detached runtime. Clear it here,
    // before native discovery, so the runtime cannot retain host credentials.
    for (const name of Object.keys(process.env)) {
      if (!['HOME', 'USER', 'LOGNAME', 'TMPDIR'].includes(name)) delete process.env[name]
    }
    Object.assign(process.env, paths, { PATH: '/usr/bin:/bin:/usr/sbin:/sbin' })
    // The SDK's generated loader can search the module path for an alternate
    // WASI provider after dlopen fails. Require the exact checked addon first.
    try {
      createRequire(import.meta.url)(paths.NAPI_RS_NATIVE_LIBRARY_PATH)
    } catch {
      throw new Error('Cannot load the verified Microsandbox native addon on this host.')
    }
    const selected = resolveRuntime({ home: this.home })
    if (
      selected.msbPath !== paths.MSB_PATH ||
      selected.libkrunfwPath !== paths.MSB_LIBKRUNFW_PATH ||
      (await resolveRuntimeVersion(selected.msbPath)) !== sdkVersion
    )
      throw new Error('Unexpected Microsandbox runtime. Reinstall OpenSwarm.')
    const context = new LocalContext({ home: this.home, configPath: paths.MSB_CONFIG_PATH })
    if (context.kind !== 'local' || context.info.apiUrl || context.info.profile)
      throw new Error('A local Microsandbox backend is required')
    return context.sandboxes
  }

  checkHost(memoryMiB = 4096, diskMiB = 20480) {
    this.#platform()
    // The pinned SDK uses a 24-hex directory and requires room for a trailing
    // NUL in sockaddr_un. Detect this before downloads or disk reservations.
    const socket = join(this.home, 'run', 'sandboxes', '0'.repeat(24), 'control.sock')
    if (Buffer.byteLength(socket) >= (process.platform === 'darwin' ? 104 : 108))
      throw new Error('The local VM needs a shorter private home directory for its Unix sockets')
    if (process.platform === 'linux') {
      try {
        accessSync('/dev/kvm', constants.R_OK | constants.W_OK)
        if (!lstatSync('/dev/kvm').isCharacterDevice()) throw new Error('Expected KVM device')
      } catch {
        throw new Error('Enable KVM and check your account access to /dev/kvm')
      }
    } else if (
      execFileSync('/usr/sbin/sysctl', ['-n', 'kern.hv_support'], { encoding: 'utf8' }).trim() !==
      '1'
    ) {
      throw new Error('Hardware virtualization is unavailable on this Mac')
    }
    const availableMemoryMiB = Math.floor(process.availableMemory() / mib)
    if (availableMemoryMiB < memoryMiB + 256 || totalmem() / mib < memoryMiB + 1024)
      throw new Error('Free memory, stop another VM or reduce the configured memory limit')
    return { availableMemoryMiB, availableDiskMiB: this.checkDisk(diskMiB * mib) }
  }

  checkDisk(bytes: number) {
    const stat = statfsSync(this.home)
    const availableDiskMiB = Math.floor((stat.bavail * stat.bsize) / mib)
    const diskMiB = Math.ceil(bytes / mib)
    if (availableDiskMiB < diskMiB + 1024)
      throw new Error('Free at least ' + (diskMiB + 1024) + ' MiB on the host for the mission VM')
    return availableDiskMiB
  }

  async doctor() {
    const developer = Boolean(process.env.SWARM_TOKEN)
    const path = process.env.PATH
    await this.ready()
    const capacity = this.checkHost()
    if (!developer) {
      const execPath = execFileSync('git', ['--exec-path'], {
        cwd: this.home,
        encoding: 'utf8',
        timeout: 5000,
        env: { PATH: path, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
      }).trim()
      const paths = [execPath, ...(path ?? '').split(delimiter)]
      if (
        !paths.some((dir) => {
          if (!dir.startsWith('/')) return false
          try {
            accessSync(join(dir, 'git-' + credentialHelper), constants.X_OK)
            return true
          } catch {
            return false
          }
        })
      )
        throw new Error('Install git-' + credentialHelper + ' and unlock your OS credential store')
    }
    return {
      platform,
      sandbox: 'microsandbox',
      sdk: sdkVersion,
      runtime: sdkVersion,
      image: this.image,
      python,
      uv,
      credentialHelper,
      ...capacity,
    }
  }

  async provision(vm: Sandbox) {
    const release = this.#release()
    await this.#tools(vm, 'install', release)
    return this.#tools(vm, 'verify', release)
  }

  async verify(vm: Sandbox) {
    return this.#tools(vm, 'verify', this.#release())
  }

  get fingerprint() {
    const files = Object.entries(this.#release()).map(([name, bytes]) => [name, digest(bytes)])
    return digest(JSON.stringify([python, uv, files]))
  }

  #release() {
    return Object.fromEntries(
      helpers.map((name) => [name, readFileSync(join(import.meta.dirname, name))])
    )
  }

  // The host supplies the verifier. On every subsequent boot it runs without
  // privilege, from /, without importing a module from the writable workspace.
  async #tools(vm: Sandbox, mode: 'install' | 'verify', release: Record<string, Buffer>) {
    if (vm.contextKind !== 'local' || (await vm.status()) !== 'running')
      throw new Error('Expected a running local VM')
    const assets: Record<string, string> = {}
    for (const [name, bytes] of Object.entries(release)) {
      assets[name] = mode === 'install' ? bytes.toString('base64') : digest(bytes)
    }
    const script = release['provision.py'].toString('utf8')
    const input = Buffer.from(JSON.stringify({ image: this.image, python, uv, assets }))
    const job = await vm.execStreamWith('/usr/bin/env', (e) =>
      e
        .args([
          '-i',
          'PATH=/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
          'HOME=' + (mode === 'install' ? '/root' : '/'),
          'LANG=C.UTF-8',
          '/usr/local/bin/python3',
          '-ISB',
          '-c',
          script,
          mode,
        ])
        .cwd('/')
        .user(mode === 'install' ? '0:0' : '1000:1000')
        .timeoutMilliseconds(mode === 'install' ? 480000 : 15000)
        .stdinBytes(input)
    )
    const chunks: Buffer[] = []
    let size = 0
    try {
      for await (const event of job) {
        if (event.kind !== 'stdout' && event.kind !== 'stderr') continue
        size += event.data.byteLength
        if (size > 64 * 1024) throw new Error('Excessive guest setup output')
        chunks.push(Buffer.from(event.data))
      }
      const result = await job.wait()
      const output = Buffer.concat(chunks).toString('utf8')
      if (!result.success) {
        const detail = output.slice(-600).replace(/[^ -~]/g, ' ')
        throw new Error('Guest tool ' + mode + ' failed. ' + detail)
      }
      const tools = JSON.parse(output) as Record<string, string>
      if (
        tools.image !== this.image ||
        tools.python !== python ||
        tools.uv !== uv ||
        ![tools.git, tools.lfs, tools.rg].every(
          (v) => typeof v === 'string' && /^[ -~]{1,128}$/.test(v)
        )
      )
        throw new Error(
          'Unexpected guest tools. Preserve the disk and check the installed release.'
        )
      return { python, uv, git: tools.git, lfs: tools.lfs, rg: tools.rg }
    } catch (error) {
      await job.kill().catch(() => undefined)
      throw error
    }
  }
}
