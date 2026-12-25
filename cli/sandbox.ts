import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, lstatSync, mkdirSync, realpathSync, rmSync, rmdirSync } from 'node:fs'
import { createServer, isIP } from 'node:net'
import { constants } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { researchLimits } from '../lib/research_tree.js'
import ResearchRuntime from './runtime.js'

// SRT also rejects host interfaces, loopback, link-local, metadata, multicast
// and unspecified addresses at connect time, including IPs returned by DNS.
export const deniedAddresses = [
  '10.0.0.0/8',
  '100.64.0.0/10',
  '172.16.0.0/12',
  '192.0.0.0/24',
  '192.0.2.0/24',
  '192.88.99.0/24',
  '192.168.0.0/16',
  '198.18.0.0/15',
  '198.51.100.0/24',
  '203.0.113.0/24',
  '240.0.0.0/4',
  '::/96',
  '64:ff9b::/96',
  '64:ff9b:1::/48',
  '100::/64',
  '2001::/23',
  '2001:db8::/32',
  '2002::/16',
  'fc00::/7',
  'fec0::/10',
]

export default class ResearchSandbox {
  constructor(
    private root: string,
    private state: string
  ) {}

  static publicWeb({ host, port }: { host: string; port?: number }) {
    return (
      (port === 80 || port === 443) &&
      !isIP(host) &&
      host.length <= 253 &&
      /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i.test(host) &&
      !/(^|\.)(localhost|local|internal|localdomain|lan|home|home\.arpa|test|invalid|onion)$/i.test(
        host
      )
    )
  }

  validate(script: string) {
    if (
      !script ||
      script.length > researchLimits.path ||
      !script.startsWith('research/') ||
      !script.endsWith('.py') ||
      script.split('/').length > researchLimits.depth + 1 ||
      script.split('/').some((part, i, parts) => {
        if (i === parts.length - 1 && ['__main__.py', '__init__.py'].includes(part)) return false
        return (
          !/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(part) ||
          part.endsWith('.') ||
          /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)
        )
      })
    )
      throw new Error('Use git swarm run research/SCRIPT.py [ARG...]')
    const file = join(this.root, script)
    const stat = lstatSync(file, { throwIfNoEntry: false })
    if (
      !stat?.isFile() ||
      stat.nlink !== 1 ||
      stat.size > researchLimits.text ||
      realpathSync(file) !== file
    )
      throw new Error('Expected a regular Python file inside research/ without links')
    if (lstatSync(file + '.lock', { throwIfNoEntry: false }))
      throw new Error('Use exact inline package pins. External script locks are not accepted.')
  }

  #lock() {
    mkdirSync(dirname(this.state), { recursive: true, mode: 0o700 })
    const lock = this.state + '.lock'
    try {
      mkdirSync(lock, { mode: 0o700 })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      throw new Error(
        'Research is already running. Check the foreground process before clearing ' + lock
      )
    }
    return () => rmdirSync(lock)
  }

  clean() {
    const unlock = this.#lock()
    try {
      rmSync(this.state, { recursive: true, force: true })
      return { removed: this.state }
    } finally {
      unlock()
    }
  }

  async execute(script: string, args: string[], files: string[]) {
    const runtime = new ResearchRuntime()
    const { python, uv, cert } = runtime.tools()
    const runner = fileURLToPath(new URL('./runner.py', import.meta.url))
    const timeout = Number(process.env.SWARM_RUN_TIMEOUT ?? 900)
    if (!Number.isInteger(timeout) || timeout < 1 || timeout > 3600)
      throw new Error('Set SWARM_RUN_TIMEOUT to 1–3600 seconds')
    if (JSON.stringify(args).length > 32000) throw new Error('Research arguments too long')
    this.validate(script)
    const unlock = this.#lock()
    const probe = createServer((socket) => socket.destroy())
    const abort = new AbortController()
    const interrupt = () => abort.abort('SIGINT')
    const terminate = () => abort.abort('SIGTERM')
    const hangup = () => abort.abort('SIGHUP')
    process.on('SIGINT', interrupt)
    process.on('SIGTERM', terminate)
    process.on('SIGHUP', hangup)
    const timer = setTimeout(() => abort.abort('timeout'), timeout * 1000)
    try {
      const scratch = join(this.root, 'scratch')
      const temp = join(this.state, 'tmp')
      for (const dir of [this.state, temp, scratch]) {
        if (!existsSync(dir)) mkdirSync(dir, { mode: 0o700 })
        if (!lstatSync(dir).isDirectory() || realpathSync(dir) !== dir)
          throw new Error('Unsafe research directory')
      }
      runtime.checkDisk(this.state, 128)
      runtime.checkDisk(scratch, 128)
      if (files.some((name) => !/^[a-z0-9_-]+\.json$/.test(name)))
        throw new Error('Unexpected mission record name')
      const inputs = [
        join(this.root, 'research'),
        join(this.root, 'data'),
        ...files.map((name) => join(this.root, name)),
      ].filter((path) => existsSync(path))
      if (inputs.some((path) => !path.startsWith(this.root + '/') || realpathSync(path) !== path))
        throw new Error('Unsafe research input path')
      probe.listen(0, '127.0.0.1')
      await once(probe, 'listening')
      const address = probe.address()
      if (!address || typeof address === 'string')
        throw new Error('Cannot check loopback isolation')
      // This is the last operation in the standalone CLI process. Sanitize
      // before loading SRT itself, including its proxy and helper discovery.
      process.chdir(this.root)
      for (const key of Object.keys(process.env)) delete process.env[key]
      Object.assign(process.env, {
        PATH: '/usr/bin:/bin',
        HOME: this.state,
        LANG: 'en_US.UTF-8',
        CLAUDE_CODE_TMPDIR: temp,
        SWARM_PYTHON: python,
        SWARM_RUNNER: runner,
        SWARM_INPUT: JSON.stringify({
          script,
          args,
          uv,
          cert,
          port: address.port,
          denied: import.meta.filename,
        }),
      })
      const localSrt = new URL(
        '../node_modules/@anthropic-ai/sandbox-runtime/dist/index.js',
        import.meta.url
      )
      if (import.meta.resolve('@anthropic-ai/sandbox-runtime') !== localSrt.href)
        throw new Error('Missing bundled OpenSwarm sandbox. Reinstall the verified CLI.')
      const {
        SandboxManager: srt,
        SandboxRuntimeConfigSchema,
        getWslVersion,
      } = await import('@anthropic-ai/sandbox-runtime')
      if (
        !srt.isSupportedPlatform() ||
        (getWslVersion() &&
          ![this.root, this.state, python, runner].every((p) => p.startsWith('/home/')))
      )
        throw new Error('Use a supported platform and keep all WSL2 files in the same Linux home')
      const dependencies = srt.checkDependencies()
      const issues = [...dependencies.errors, ...dependencies.warnings]
      if (issues.length) throw new Error('Sandbox prerequisites: ' + issues.join(', '))
      const system =
        process.platform === 'darwin'
          ? [
              '/System/Library',
              '/private/etc/ssl/openssl.cnf',
              '/dev/null',
              '/dev/random',
              '/dev/urandom',
            ]
          : [
              '/lib',
              '/lib64',
              '/usr/lib64',
              '/etc/ld.so.cache',
              '/etc/ssl/openssl.cnf',
              '/etc/alternatives',
            ]
      const readable = [
        // Seatbelt needs to read the working directory itself. A separate
        // deny below keeps all children except the named inputs inaccessible.
        ...(process.platform === 'darwin' ? [this.root] : []),
        ...inputs,
        this.state,
        scratch,
        uv,
        cert,
        runner,
        dirname(dirname(python)),
        '/bin',
        '/usr/bin',
        '/usr/lib',
        '/usr/share',
        ...system.filter((p) => existsSync(p)),
      ]
      const policy = SandboxRuntimeConfigSchema.parse({
        filesystem: {
          denyRead: process.platform === 'darwin' ? ['/', './*'] : ['/'],
          allowRead: readable.map((path) => ({ path, literal: true })),
          allowWrite: [scratch, this.state].map((path) => ({ path, literal: true })),
          denyWrite: ['/tmp/claude', '/private/tmp/claude', '/dev/tty'],
        },
        network: {
          allowedDomains: [],
          deniedDomains: [],
          deniedResolvedAddresses: deniedAddresses,
          allowLocalBinding: false,
          allowAllUnixSockets: false,
        },
        enableWeakerNestedSandbox: false,
        enableWeakerNetworkIsolation: false,
        allowPty: false,
      })
      try {
        await srt.initialize(policy, async (host) => ResearchSandbox.publicWeb(host))
        if (
          !srt.isSandboxingEnabled() ||
          !(await srt.waitForNetworkInitialization()) ||
          !srt.getProxyPort()
        )
          throw new Error('Sandbox networking unavailable')
        const { argv } = await srt.wrapWithSandboxArgv(
          'exec "$SWARM_PYTHON" -ISB "$SWARM_RUNNER"',
          '/bin/bash',
          undefined,
          abort.signal
        )
        if (process.platform === 'darwin') {
          // The pinned Seatbelt profile includes these by default. This client
          // has no use for host preferences or Keychain IPC. Fail on API drift.
          for (const grant of [
            '(global-name "com.apple.securityd.xpc")',
            '(allow user-preference-read)',
          ]) {
            if (!argv[2].includes(grant)) throw new Error('Unexpected Seatbelt policy')
            argv[2] = argv[2].replace(grant, '')
          }
        }
        abort.signal.throwIfAborted()
        const child = spawn(argv[0], argv.slice(1), {
          cwd: this.root,
          detached: true,
          stdio: ['ignore', 'inherit', 'inherit'],
        })
        const kill = () => {
          if (!child.pid) return
          try {
            process.kill(-child.pid, 'SIGKILL')
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error
          }
        }
        abort.signal.addEventListener('abort', kill, { once: true })
        try {
          const [code, signal] = (await once(child, 'exit')) as [
            number | null,
            NodeJS.Signals | null,
          ]
          abort.signal.throwIfAborted()
          return code ?? (signal ? 128 + constants.signals[signal] : 1)
        } finally {
          abort.signal.removeEventListener('abort', kill)
          kill()
        }
      } finally {
        srt.cleanupAfterCommand()
        await srt.reset()
      }
    } catch (error) {
      if (!abort.signal.aborted) throw error
      if (abort.signal.reason === 'timeout') {
        process.stderr.write('Research timed out after ' + timeout + ' seconds\n')
        return 124
      }
      return 128 + constants.signals[abort.signal.reason as NodeJS.Signals]
    } finally {
      clearTimeout(timer)
      process.off('SIGINT', interrupt)
      process.off('SIGTERM', terminate)
      process.off('SIGHUP', hangup)
      probe.close()
      unlock()
    }
  }
}
