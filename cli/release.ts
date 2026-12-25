import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  copyFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import ts from 'typescript'
import { digest } from '../lib/protocol.js'

// Assembler hook for dev, tests, codegen and builds. Publish only the participant
// client and its bundled dependency closure. No application settings or server code.
class ParticipantRelease {
  static build() {
    const root = join(import.meta.dirname, '..')
    mkdirSync(join(root, 'tmp'), { recursive: true })
    const staging = mkdtempSync(join(root, 'tmp', 'cli-'))
    const output = join(root, 'public', 'openswarm')
    try {
      const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'))
      const runtime = '@anthropic-ai/sandbox-runtime'
      const { version, dependencies } = lock.packages['node_modules/' + runtime]
      const manifest = {
        name: 'openswarm-cli',
        version: lock.version,
        type: 'module',
        license: 'MIT',
        engines: { node: '24.x' },
        files: ['cli', 'lib', 'openswarm', 'LICENSE'],
        dependencies: { [runtime]: version },
        bundleDependencies: [runtime],
      }
      // The local pilot runs with umask 077. Keep generated archive entries
      // reproducible without changing the app process's permissions.
      const emit = (file: string, contents: string | Buffer) => {
        writeFileSync(file, contents)
        chmodSync(file, 0o644)
      }
      emit(join(staging, 'package.json'), JSON.stringify(manifest))
      for (const [dir, names] of Object.entries({
        cli: [
          'artifacts',
          'client',
          'editor',
          'git',
          'git_swarm',
          'install',
          'investigation',
          'lfs',
          'runtime',
          'sandbox',
          'workspace',
        ],
        lib: ['protocol', 'research_tree', 'record_metadata'],
      })) {
        mkdirSync(join(staging, dir))
        for (const name of names) {
          const source = readFileSync(join(root, dir, name + '.ts'), 'utf8')
          const { outputText } = ts.transpileModule(source, {
            compilerOptions: { target: ts.ScriptTarget.ES2024, module: ts.ModuleKind.ESNext },
          })
          emit(join(staging, dir, name + '.js'), outputText)
        }
      }
      mkdirSync(join(staging, 'openswarm'))
      const skill = readFileSync(join(root, 'cli', 'openswarm', 'SKILL.md'))
      emit(join(staging, 'openswarm', 'SKILL.md'), skill)
      copyFileSync(join(root, 'cli', 'runner.py'), join(staging, 'cli', 'runner.py'))
      emit(
        join(staging, 'cli', 'beyond-neptune.md'),
        readFileSync(join(root, 'cli', 'beyond-neptune.md'))
      )
      copyFileSync(join(root, 'LICENSE'), join(staging, 'LICENSE'))
      // npm pack can resolve nested dependencies through a node_modules symlink
      // into ../ paths. Stage real directories for SRT and its hoisted packages.
      const sandbox = 'node_modules/' + runtime
      const packages = [sandbox]
      for (const name of Object.keys(dependencies)) {
        const path = 'node_modules/' + name
        if (!lock.packages[sandbox + '/' + path]) packages.push(path)
      }
      for (const path of packages)
        cpSync(join(root, path), join(staging, path), { recursive: true })
      const [archive] = JSON.parse(
        execFileSync('npm', ['pack', '--json', '--offline', '--ignore-scripts'], {
          cwd: staging,
          encoding: 'utf8',
        })
      )
      const assets = new Set<string>(archive.files.map(({ path }: { path: string }) => path))
      for (const path of assets)
        if (path.startsWith('/') || path.split('/').includes('..'))
          throw new Error('Invalid participant archive path ' + path)
      for (const asset of [
        'dist/index.js',
        'vendor/seccomp/x64/apply-seccomp',
        'vendor/seccomp/arm64/apply-seccomp',
      ]) {
        if (!assets.has('node_modules/' + runtime + '/' + asset))
          throw new Error('Missing sandbox asset ' + asset)
      }
      const bytes = readFileSync(join(staging, archive.filename))
      const sha256 = digest(bytes)
      const skillHash = digest(skill)
      const instructions = readFileSync(join(root, 'cli', 'join.txt'), 'utf8')
        .replace('{{skill}}', skillHash)
        .replace('{{archive}}', sha256)
      const release = digest(instructions)
      const folder = join(output, release)
      mkdirSync(folder, { recursive: true })
      const publish = (file: string, value: string | Buffer) => {
        const temp = file + '.' + process.pid
        writeFileSync(temp, value)
        renameSync(temp, file)
      }
      publish(join(folder, 'git-swarm.tgz'), bytes)
      publish(join(folder, 'SKILL.md'), skill)
      publish(join(folder, 'join.txt'), instructions)
      const metadata = JSON.stringify({ release, sha256, skill: skillHash }) + '\n'
      publish(join(output, 'current.json'), metadata)
      // Avoid shipping an accumulating history of old downloads from a
      // developer checkout. Retain the last release for an open dialog.
      const older = readdirSync(output, { withFileTypes: true })
        .filter(
          (entry) =>
            entry.isDirectory() && /^[a-f0-9]{64}$/.test(entry.name) && entry.name !== release
        )
        .map((entry) => join(output, entry.name))
        .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)
      for (const dir of older.slice(1)) rmSync(dir, { recursive: true, force: true })
    } finally {
      rmSync(staging, { recursive: true, force: true })
    }
  }
}

export default ParticipantRelease.build
