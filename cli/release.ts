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
import { dirname, join } from 'node:path'
import { gzipSync } from 'node:zlib'
import ts from 'typescript'
import { digest } from '../lib/protocol.js'
import Distribution, { pilot, targets } from './distribution.js'
import { helpers, native, sdkVersion } from './native.js'

// Assembler hook for dev, tests, codegen and builds. Assemble all supported
// platforms offline, even on an application builder for a different CPU.
export class ParticipantRelease {
  #files = new Map<string, string>()

  constructor(private root: string) {}

  static assemble() {
    new ParticipantRelease(join(import.meta.dirname, '..')).build()
  }

  #read(file: string) {
    const path = join(this.root, file)
    if (!lstatSync(path).isFile()) throw new Error('Invalid release input ' + file)
    return readFileSync(path, 'utf8')
  }

  #compile(file: string) {
    const source = this.#read(file)
    return ts.transpileModule(source, {
      compilerOptions: { target: ts.ScriptTarget.ES2024, module: ts.ModuleKind.ESNext },
    }).outputText
  }

  // Follow the standalone entry point, never a repository-wide *.ts glob.
  #include(path: string) {
    if (this.#files.has(path)) return
    if (!/^(?:cli|lib)\/[a-z_0-9]+\.js$/.test(path))
      throw new Error('Unexpected CLI import ' + path)
    const source = this.#compile(path.slice(0, -3) + '.ts')
    this.#files.set(path, source)
    for (const { fileName } of ts.preProcessFile(source, true, true).importedFiles) {
      if (fileName.startsWith('node:') || fileName === 'microsandbox') continue
      if (!fileName.startsWith('.')) throw new Error('Unexpected CLI dependency ' + fileName)
      this.#include(join(dirname(path), fileName))
    }
  }

  #sdk(name: string) {
    const base = 'node_modules/' + name
    const metadata = this.#read(base + '/package.json')
    const pkg = JSON.parse(metadata)
    if (pkg.name !== name || pkg.version !== sdkVersion)
      throw new Error('Wrong SDK package ' + name)
    this.#files.set(base + '/package.json', metadata)
    // Only the SDK's JavaScript is portable. The matching native package is
    // selected from the lockfile below, then verified during installation.
    const scripts = readdirSync(join(this.root, base, 'dist'), {
      recursive: true,
      encoding: 'utf8',
    })
    for (const file of scripts.sort()) {
      if (!file.endsWith('.js')) continue
      const path = base + '/dist/' + file
      this.#files.set(path, this.#read(path))
    }
    if (!this.#files.has(join(base, pkg.main))) throw new Error('Incomplete SDK package ' + name)
  }

  build() {
    this.#files.clear()
    const lock = JSON.parse(this.#read('package-lock.json'))
    this.#include('cli/openswarm.js')
    this.#files.set(
      'package.json',
      JSON.stringify({
        name: 'openswarm-cli',
        version: lock.version,
        type: 'module',
        license: 'MIT',
        bin: { openswarm: './cli/openswarm.js' },
        engines: { node: '24.x' },
      })
    )
    const skill = this.#read('cli/openswarm/SKILL.md')
    this.#files.set('openswarm/SKILL.md', skill)
    this.#files.set('LICENSE', this.#read('LICENSE'))
    for (const file of helpers) this.#files.set('cli/' + file, this.#read('cli/' + file))
    for (const name of ['microsandbox', '@microsandbox/core', '@microsandbox/types'])
      this.#sdk(name)
    const binding = 'node_modules/microsandbox/native/index.cjs'
    this.#files.set(binding, this.#read(binding))
    // The pinned SDK tarballs omit their Apache 2.0 license text. The same
    // standard terms are shipped by the project's pinned TypeScript compiler.
    this.#files.set('LICENSE-APACHE-2.0', this.#read('node_modules/typescript/LICENSE.txt'))
    const archives = new Map<string, Buffer>()
    const platforms: Record<string, { file: string; sha256: string }> = {}
    for (const platform of targets) {
      const dependency = lock.packages['node_modules/@superradcompany/microsandbox-' + platform]
      if (
        dependency.version !== sdkVersion ||
        !/^sha512-[A-Za-z0-9+/]{86}==$/.test(dependency.integrity)
      )
        throw new Error('Missing native lockfile pin for ' + platform)
      // No archive paths from an untrusted extraction tool. Each entry is
      // exactly a UTF-8 regular file, with paths validated by the installer.
      const bytes = gzipSync(
        Buffer.from(
          JSON.stringify({
            platform,
            integrity: dependency.integrity,
            native: native[platform],
            files: [...this.#files],
          })
        )
      )
      // gzip records the builder's OS at byte 9. Mark it unknown so building
      // the same CLI on macOS and Linux produces the same release URL.
      bytes[9] = 0xff
      const file = 'openswarm-' + platform + '.json.gz'
      platforms[platform] = { file, sha256: digest(bytes) }
      archives.set(file, bytes)
    }
    const manifest =
      JSON.stringify({ version: 1, cli: lock.version, sdk: sdkVersion, pilot, platforms }) + '\n'
    const installer = this.#compile('cli/install.ts')
    const instructions = this.#read('cli/join.txt')
      .replace('{{skill}}', digest(skill))
      .replace('{{manifest}}', digest(manifest))
      .replace('{{installer}}', digest(installer))
    const release = digest(instructions)
    const output = join(this.root, 'public', 'openswarm')
    mkdirSync(output, { recursive: true })
    const staging = mkdtempSync(join(output, '.stage-'))
    try {
      const pending = join(staging, release)
      mkdirSync(pending)
      for (const [file, bytes] of archives) writeFileSync(join(pending, file), bytes)
      writeFileSync(join(pending, 'manifest.json'), manifest)
      writeFileSync(join(pending, 'install.mjs'), installer)
      writeFileSync(join(pending, 'SKILL.md'), skill)
      writeFileSync(join(pending, 'join.txt'), instructions)
      new Distribution(staging).verify(release)

      const bundles = readdirSync(output, { withFileTypes: true })
      const directory = join(output, release)
      mkdirSync(directory, { recursive: true })
      if (!lstatSync(directory).isDirectory()) throw new Error('Unsafe release directory')
      for (const name of readdirSync(pending))
        renameSync(join(pending, name), join(directory, name))
      const pointer = join(staging, 'current.json')
      writeFileSync(pointer, JSON.stringify({ release }) + '\n')
      renameSync(pointer, join(output, 'current.json'))

      // The public download directory contains only the active release. Switch
      // the pointer before removing superseded, content-addressed bundles.
      for (const entry of bundles) {
        if (entry.isDirectory() && /^[a-f0-9]{64}$/.test(entry.name) && entry.name !== release)
          rmSync(join(output, entry.name), { recursive: true, force: true })
      }
    } finally {
      rmSync(staging, { recursive: true, force: true })
    }
  }
}

export default ParticipantRelease.assemble
