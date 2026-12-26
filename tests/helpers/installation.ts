import type { TestContext } from '@japa/runner/core'
import { spawnSync } from 'node:child_process'
import {
  constants,
  copyFileSync,
  cpSync,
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
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { gunzipSync, gzipSync } from 'node:zlib'
import { digest } from '#lib/protocol'
import { ParticipantRelease } from '../../cli/release.js'

// Exercise the bootstrapped installer without sharing a participant's home
// or booting a VM. The native contract covers a successful agent setup.
export default class Installation {
  readonly root = mkdtempSync(join(realpathSync(tmpdir()), 'openswarm install-'))
  readonly home = join(this.root, 'home')
  readonly bin = join(this.home, '.local/bin')
  readonly current = join(this.home, '.local/share/openswarm/current')
  readonly platform =
    process.platform + '-' + process.arch + (process.platform === 'linux' ? '-gnu' : '')
  readonly runtime = 'node_modules/@superradcompany/microsandbox-' + this.platform
  readonly installer = join(this.root, 'build/cli/install.js')
  readonly base = join(this.root, 'build/public/openswarm')
  readonly release: string

  constructor(cleanup: TestContext['cleanup']) {
    cleanup(() => rmSync(this.root, { recursive: true, force: true }))
    mkdirSync(this.bin, { recursive: true })
    mkdirSync(join(this.root, 'build/cli'), { recursive: true })
    writeFileSync(join(this.root, 'package.json'), '{"type":"module"}')
    const assets = join(process.cwd(), 'public/openswarm')
    const pointer = readFileSync(join(assets, 'current.json'))
    const { release } = JSON.parse(pointer.toString())
    this.release = join(this.base, release)
    cpSync(join(assets, release), this.release, { recursive: true })
    writeFileSync(join(this.base, 'current.json'), pointer)
    copyFileSync(join(this.release, 'install.mjs'), this.installer)
  }

  rebuild(change: (instructions: string) => string) {
    const source = join(this.root, 'build')
    for (const name of ['LICENSE', 'package-lock.json']) copyFileSync(name, join(source, name))
    for (const name of ['lib', 'node_modules'])
      symlinkSync(join(process.cwd(), name), join(source, name), 'dir')
    cpSync('cli', join(source, 'cli'), { recursive: true })
    const prompt = join(source, 'cli', 'join.txt')
    writeFileSync(prompt, change(readFileSync(prompt, 'utf8')))
    new ParticipantRelease(source).build()
  }

  includeRuntime() {
    cpSync(join(process.cwd(), this.runtime), join(this.root, this.runtime), {
      recursive: true,
      mode: constants.COPYFILE_FICLONE,
    })
  }

  // A package can be internally consistent yet contain an unsafe entry. The
  // installer must refuse it even after both outer digests have been checked.
  addUnsafePath() {
    const manifestFile = join(this.release, 'manifest.json')
    const before = readFileSync(manifestFile)
    const manifest = JSON.parse(before.toString())
    const target = manifest.platforms[this.platform]
    const path = join(this.release, target.file)
    const archive = JSON.parse(gunzipSync(readFileSync(path)).toString())
    archive.files.push(['../../outside', 'escaped'])
    const bytes = gzipSync(Buffer.from(JSON.stringify(archive)))
    writeFileSync(path, bytes)
    target.sha256 = digest(bytes)
    const after = JSON.stringify(manifest)
    writeFileSync(manifestFile, after)
    const prompt = join(this.release, 'join.txt')
    const updated = readFileSync(prompt, 'utf8').replace(digest(before), digest(after))
    const release = digest(updated)
    writeFileSync(prompt, updated)
    renameSync(this.release, join(this.base, release))
    writeFileSync(join(this.base, 'current.json'), JSON.stringify({ release }))
  }

  install() {
    return this.run(this.installer, '--local')
  }

  installLocalRelease() {
    this.includeRuntime()
    const result = this.install()
    if (result.status !== 0) throw result.error ?? new Error(result.stderr)
    return readlinkSync(this.current)
  }

  // Fail any fresh installation before setup can start a VM. A verified
  // repeat can still use the intact binaries in its active release.
  installWithBrokenRuntime(agent?: string) {
    const runtime = join(this.root, this.runtime)
    mkdirSync(runtime, { recursive: true })
    writeFileSync(join(runtime, 'microsandbox.' + this.platform + '.node'), 'wrong binary')
    return this.run(this.installer, '--local', ...(agent ? ['--agent', agent] : []))
  }

  bootstrap(origin: string) {
    const url = origin + '/openswarm/' + basename(this.release) + '/join.txt'
    return this.run(join(this.release, 'install.mjs'), '--agent', 'manual', '--release', url)
  }

  command(command: string) {
    return this.run(join(this.bin, 'openswarm'), command, '--json')
  }

  private run(file: string, ...args: string[]) {
    return spawnSync(process.execPath, [file, ...args], {
      env: { HOME: this.home, PATH: process.env.PATH },
      cwd: this.home,
      encoding: 'utf8',
      timeout: 15000,
    })
  }
}
