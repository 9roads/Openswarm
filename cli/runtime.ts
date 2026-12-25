import { execFileSync } from 'node:child_process'
import {
  accessSync,
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statfsSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, join, relative } from 'node:path'
import { rootCertificates } from 'node:tls'
import { digest } from '../lib/protocol.js'
import { credentialHelper } from './client.js'
import { read, save } from './workspace.js'

const uvVersion = '0.12.2'
const pythonVersion = '3.13.14'
// astral-sh/uv release archive SHA-256, then the extracted executable SHA-256.
// uv itself pins and checks the python-build-standalone archive for each target.
const targets = {
  'darwin-arm64': [
    'aarch64-apple-darwin',
    'fa909fea3bc06f460db79017030a221fdbc43ec4478f089cb554d8335c090817',
    '1fb9a1083a299ec9dee6d44af22959741b808e1ae308c13c9afb5c330d48279a',
  ],
  'darwin-x64': [
    'x86_64-apple-darwin',
    'a6e6506a9109801222d65d17461abf4ed13bdecc5d2b13af0495418a82972c6b',
    'e93d5a8bd3f76c4a6056972af6e3e4776a723c79aedf12fe77fc7ff3ab1dac4c',
  ],
  'linux-arm64': [
    'aarch64-unknown-linux-gnu',
    '19b7f1f66895261fbaa07f8ea91da0f86337ad4e47efa594e87641c1718ffc52',
    'a06cf7f09656bfb6ab330f66455af8cb51655bcfe75f89ff3d1041753bb3ebe0',
  ],
  'linux-x64': [
    'x86_64-unknown-linux-gnu',
    'd66e96b5f1ca3b99806eee283a8125d33a0bd669e6e6d9bc4ab7ffda63c41bf4',
    '72c5f455cd0e9793910f6a1db255de37b610a36a8db858afa3c72e34668e23e2',
  ],
}
const platform = process.platform + '-' + process.arch
const certificates = rootCertificates.join('\n') + '\n'

export default class ResearchRuntime {
  readonly directory = join(homedir(), '.local', 'share', 'openswarm', 'runtime')
  readonly root = join(this.directory, platform + '-uv' + uvVersion + '-python' + pythonVersion)
  readonly target = targets[platform as keyof typeof targets]

  #platform() {
    if (!this.target)
      throw new Error(
        'Use macOS or Linux on arm64 or x64. On Windows use a supported WSL2 Linux home.'
      )
    if (!process.versions.node.startsWith('24.'))
      throw new Error('Install Node.js 24 to use the research sandbox')
    if (process.getuid?.() === 0) throw new Error('Use a regular user account for research')
    if (
      process.platform === 'linux' &&
      !(process.report.getReport() as { header: { glibcVersionRuntime?: string } }).header
        .glibcVersionRuntime
    )
      throw new Error('The pilot requires glibc on Linux')
  }

  prerequisites() {
    this.#platform()
    const execPath = execFileSync('git', ['--exec-path'], { encoding: 'utf8' }).trim()
    const paths = [execPath, ...(process.env.PATH ?? '').split(delimiter)]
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

  checkDisk(path: string, mib: number) {
    const stat = statfsSync(path)
    if (stat.bavail * stat.bsize < mib * 1024 ** 2)
      throw new Error('Free at least ' + mib + ' MiB before continuing')
  }

  tools() {
    this.#platform()
    if (!existsSync(join(this.root, 'runtime.json')))
      throw new Error('Private runtime unavailable. Run git swarm setup before doing research.')
    const { interpreter, sha256 } = read<{ interpreter: string; sha256: string }>(
      join(this.root, 'runtime.json')
    )
    const root = realpathSync(this.root)
    const uv = join(root, 'uv')
    const python = join(root, interpreter)
    const cert = join(root, 'roots.pem')
    if (
      !python.startsWith(join(root, 'python') + '/') ||
      [python, uv, cert].some((file) => !lstatSync(file).isFile() || realpathSync(file) !== file) ||
      digest(readFileSync(uv)) !== this.target[2] ||
      digest(readFileSync(python)) !== sha256 ||
      readFileSync(cert, 'utf8') !== certificates
    )
      throw new Error('Private runtime verification failed. Reinstall the OpenSwarm runtime.')
    return { python, uv, cert }
  }

  async provision() {
    this.prerequisites()
    // A verified update of Node can also update its public TLS roots.
    if (existsSync(this.root)) {
      const cert = join(this.root, 'roots.pem')
      if (readFileSync(cert, 'utf8') !== certificates) {
        const fresh = join(this.root, 'roots.' + process.pid)
        writeFileSync(fresh, certificates, { mode: 0o600, flag: 'wx' })
        renameSync(fresh, cert)
      }
      return
    }
    mkdirSync(this.directory, { recursive: true, mode: 0o700 })
    this.checkDisk(this.directory, 320)
    const stage = mkdtempSync(join(realpathSync(this.directory), 'install-'))
    try {
      const [triplet, archiveHash, executableHash] = this.target
      const asset = 'uv-' + triplet
      const url =
        'https://github.com/astral-sh/uv/releases/download/' + uvVersion + '/' + asset + '.tar.gz'
      const download = await fetch(url, { signal: AbortSignal.timeout(120000) })
      if (
        !download.ok ||
        !download.body ||
        !download.url.startsWith('https:') ||
        Number(download.headers.get('content-length')) > 32 * 1024 ** 2
      )
        throw new Error('Could not download the pinned uv archive')
      const chunks = []
      let total = 0
      for await (const chunk of download.body) {
        total += chunk.byteLength
        if (total > 32 * 1024 ** 2) throw new Error('Oversized uv archive')
        chunks.push(chunk)
      }
      const bytes = Buffer.concat(chunks)
      if (digest(bytes) !== archiveHash) throw new Error('uv archive verification failed')
      const env = {
        PATH: '/usr/bin:/bin',
        HOME: stage,
        TMPDIR: stage,
        UV_NO_CONFIG: '1',
        UV_PYTHON_INSTALL_DIR: join(stage, 'python'),
        UV_CACHE_DIR: join(stage, 'cache'),
      }
      const options = { cwd: stage, env, timeout: 180000, encoding: 'utf8' as const }
      execFileSync('/usr/bin/tar', ['-xzf', '-', '--strip-components=1', asset + '/uv'], {
        ...options,
        input: bytes,
      })
      const uv = join(stage, 'uv')
      if (digest(readFileSync(uv)) !== executableHash)
        throw new Error('uv executable verification failed')
      execFileSync(uv, ['python', 'install', '--no-bin', '--no-progress', pythonVersion], options)
      const python = realpathSync(
        execFileSync(
          uv,
          [
            'python',
            'find',
            '--no-project',
            '--managed-python',
            '--no-python-downloads',
            pythonVersion,
          ],
          options
        ).trim()
      )
      if (
        !python.startsWith(env.UV_PYTHON_INSTALL_DIR + '/') ||
        execFileSync(python, ['-ISB', '--version'], options).trim() !== 'Python ' + pythonVersion
      )
        throw new Error('Private Python verification failed')
      save(join(stage, 'runtime.json'), {
        interpreter: relative(stage, python),
        sha256: digest(readFileSync(python)),
      })
      writeFileSync(join(stage, 'roots.pem'), certificates)
      rmSync(env.UV_CACHE_DIR, { recursive: true, force: true })
      renameSync(stage, this.root)
    } finally {
      rmSync(stage, { recursive: true, force: true })
    }
  }

  async doctor() {
    this.prerequisites()
    this.tools()
    const { default: ResearchSandbox } = await import('./sandbox.js')
    const test = mkdtempSync(join(realpathSync(this.directory), 'check-'))
    try {
      const root = join(test, 'worktree')
      mkdirSync(join(root, 'research'), { recursive: true })
      writeFileSync(
        join(root, 'research', 'check.py'),
        [
          '# /// script',
          '# dependencies = []',
          '# ///',
          'import sys, urllib.request, pathlib',
          'if sys.version.split()[0] != "' +
            pythonVersion +
            '": raise SystemExit("Incorrect Python")',
          'pathlib.Path("scratch/checked").write_text("ok")',
          'with urllib.request.urlopen("https://pypi.org/simple/pip/",timeout=15) as page:',
          '    if page.status != 200: raise SystemExit("PyPI unavailable")',
          '',
        ].join('\n')
      )
      const sandbox = new ResearchSandbox(root, join(test, 'state'))
      if (
        (await sandbox.execute('research/check.py', [], [])) !== 0 ||
        readFileSync(join(root, 'scratch', 'checked'), 'utf8') !== 'ok'
      )
        throw new Error('Sandbox checks failed. Stop before joining or executing research.')
      return { sandbox: 'ok', platform, uv: uvVersion, python: pythonVersion, credentialHelper }
    } finally {
      rmSync(test, { recursive: true, force: true })
    }
  }
}
