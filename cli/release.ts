import { execFileSync } from 'node:child_process'
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { digest } from '../lib/protocol.js'
import Distribution, { platforms, preview, sdkVersion, windowsCandidate } from './distribution.js'

// Zig supplies the C toolchain for the Go SDK. Windows also needs the
// external linker for the bridge's CRT functions and stack probes.
export class ParticipantRelease {
  constructor(private root: string) {}

  static assemble() {
    new ParticipantRelease(join(import.meta.dirname, '..')).build()
  }

  #read(file: string) {
    const path = join(this.root, file)
    if (!lstatSync(path).isFile()) throw new Error('Invalid release input ' + file)
    return readFileSync(path, 'utf8')
  }

  #go(args: string[], env: NodeJS.ProcessEnv = {}) {
    return execFileSync('sh', ['cli/go.sh', ...args], {
      cwd: this.root,
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'inherit'],
      encoding: 'utf8',
    }).trim()
  }

  build() {
    this.#assemble(join(this.root, 'public', 'openswarm'), preview)
  }

  buildWindows() {
    this.#assemble(join(this.root, 'tmp', 'windows', 'openswarm'), windowsCandidate)
  }

  #assemble(output: string, channel: typeof preview) {
    const { targets, pilot } = channel
    mkdirSync(output, { recursive: true })
    const staging = mkdtempSync(join(output, '.stage-'))
    try {
      const { version } = JSON.parse(this.#read('package-lock.json'))
      if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('Invalid CLI version')
      const module = 'github.com/superradcompany/microsandbox/sdk/go'
      if (this.#go(['list', '-m', '-f', '{{.Version}}', module]) !== 'v' + sdkVersion)
        throw new Error('Unexpected Microsandbox Go SDK')
      const skill = this.#read('cli/openswarm/SKILL.md')
      const dependencies = [['Microsandbox Go SDK', module]]
      if (targets.some((target) => platforms[target][0] === 'windows')) {
        dependencies.push(
          ['Windows Credential Manager', 'github.com/danieljoos/wincred'],
          ['Go system calls', 'golang.org/x/sys']
        )
      }
      const licenses = [
        this.#read('LICENSE'),
        'Go\n' + readFileSync(join(this.#go(['env', 'GOROOT']), 'LICENSE'), 'utf8'),
        ...dependencies.map(
          ([name, dependency]) =>
            name +
            '\n' +
            readFileSync(
              join(this.#go(['list', '-m', '-f', '{{.Dir}}', dependency]), 'LICENSE'),
              'utf8'
            )
        ),
      ].join('\n')
      const assets: Record<string, { file: string; sha256: string }> = {}
      const pending = join(staging, 'release')
      mkdirSync(pending)
      for (const target of targets) {
        const [GOOS, GOARCH, triple] = platforms[target]
        const file = Distribution.filename(target)
        // Strip the external linker's CodeView record too. Its PDB ID varies
        // between builds even with Go's own build ID disabled.
        const linker = GOOS === 'windows' ? 'external -extldflags=-s' : 'internal'
        const path = join(pending, file)
        this.#go(
          [
            'build',
            '-mod=readonly',
            '-trimpath',
            '-buildvcs=false',
            '-tags=netgo,osusergo',
            // Go's build ID includes the local build environment. The
            // published SHA-256 should identify the executable itself.
            '-ldflags=-s -w -buildid= -linkmode=' + linker + ' -X main.version=' + version,
            '-o',
            path,
            '.',
          ],
          { GOOS, GOARCH, CC: 'zig cc -target ' + triple }
        )
        assets[target] = { file, sha256: digest(readFileSync(path)) }
      }
      const guest = digest(this.#read('cli/guest_runtime.json'))
      const manifest =
        JSON.stringify({
          version: 2,
          cli: version,
          sdk: sdkVersion,
          guest,
          pilot,
          platforms: assets,
        }) + '\n'
      const instructions = this.#read('cli/join.txt')
        .replace('{{skill}}', digest(skill))
        .replace('{{manifest}}', digest(manifest))
        .replace('{{licenses}}', digest(licenses))
        .replace(
          '{{binaries}}',
          Object.values(assets)
            .map((a) => a.sha256 + '  ' + a.file)
            .join('\n')
        )
      const release = digest(instructions)
      writeFileSync(join(pending, 'manifest.json'), manifest)
      writeFileSync(join(pending, 'SKILL.md'), skill)
      writeFileSync(join(pending, 'LICENSES.txt'), licenses)
      writeFileSync(join(pending, 'join.txt'), instructions)
      const checked = join(staging, release)
      renameSync(pending, checked)
      new Distribution(staging, channel).verify(release)
      const directory = join(output, release)
      mkdirSync(directory, { recursive: true })
      if (!lstatSync(directory).isDirectory()) throw new Error('Unsafe release directory')
      for (const name of readdirSync(checked))
        renameSync(join(checked, name), join(directory, name))
      const pointer = join(staging, 'current.json')
      writeFileSync(pointer, JSON.stringify({ release }) + '\n')
      renameSync(pointer, join(output, 'current.json'))

      for (const entry of readdirSync(output, { withFileTypes: true })) {
        if (entry.isDirectory() && /^[a-f0-9]{64}$/.test(entry.name) && entry.name !== release)
          rmSync(join(output, entry.name), { recursive: true, force: true })
      }
    } finally {
      rmSync(staging, { recursive: true, force: true })
    }
  }
}

export default ParticipantRelease.assemble
