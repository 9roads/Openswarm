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
import { basename, join } from 'node:path'
import { digest } from '#lib/protocol'
import { ParticipantRelease } from '../../cli/release.js'
import { platform } from './participant_cli.js'

// A private copy makes tampering tests independent of the public distribution.
export default class Installation {
  // Keep the synthetic home short enough for the native Unix sockets.
  readonly root = mkdtempSync(join(realpathSync('/tmp'), 'os i-'))
  readonly home = join(this.root, 'home')
  readonly bin = join(this.home, '.local/bin')
  readonly current = join(this.home, '.local/share/openswarm/current')
  readonly base = join(this.root, 'build/public/openswarm')
  readonly runtime = join(this.home, '.openswarm/vm')
  readonly binary = 'openswarm-' + platform + '.bin'
  release: string

  constructor(cleanup: TestContext['cleanup']) {
    cleanup(() => rmSync(this.root, { recursive: true, force: true }))
    mkdirSync(this.bin, { recursive: true })
    const assets = join(process.cwd(), 'public/openswarm')
    const pointer = readFileSync(join(assets, 'current.json'))
    const { release } = JSON.parse(pointer.toString())
    this.release = join(this.base, release)
    cpSync(join(assets, release), this.release, {
      recursive: true,
      mode: constants.COPYFILE_FICLONE,
    })
    writeFileSync(join(this.base, 'current.json'), pointer)
  }

  rebuild(change: (instructions: string) => string) {
    const source = join(this.root, 'build')
    for (const name of ['LICENSE', 'package-lock.json']) copyFileSync(name, join(source, name))
    symlinkSync(join(process.cwd(), 'node_modules'), join(source, 'node_modules'), 'dir')
    cpSync('cli', join(source, 'cli'), { recursive: true })
    const prompt = join(source, 'cli', 'join.txt')
    writeFileSync(prompt, change(readFileSync(prompt, 'utf8')))
    new ParticipantRelease(source).build()
  }

  changeAsset(change: (asset: { file: string; sha256: string }) => void) {
    const metadata = join(this.release, 'manifest.json')
    const before = readFileSync(metadata)
    const manifest = JSON.parse(before.toString())
    change(manifest.platforms[platform])
    const after = JSON.stringify(manifest)
    this.#replace(metadata, before, after)
  }

  changeSkill(skill: string) {
    const file = join(this.release, 'SKILL.md')
    this.#replace(file, readFileSync(file), skill)
  }

  #replace(file: string, before: Buffer, after: string) {
    writeFileSync(file, after)
    const prompt = join(this.release, 'join.txt')
    const updated = readFileSync(prompt, 'utf8').replace(digest(before), digest(after))
    const release = digest(updated)
    writeFileSync(prompt, updated)
    const next = join(this.base, release)
    renameSync(this.release, next)
    this.release = next
  }

  install(agent?: string) {
    return this.run(
      join(this.release, this.binary),
      'install',
      '--local',
      ...(agent ? ['--agent', agent] : [])
    )
  }

  installLocalRelease() {
    const result = this.install()
    if (result.status !== 0) throw result.error ?? new Error(result.stderr)
    return readlinkSync(this.current)
  }

  breakRuntime() {
    mkdirSync(join(this.runtime, 'bin'), { recursive: true, mode: 0o700 })
    writeFileSync(join(this.runtime, 'bin/msb'), 'wrong binary', { mode: 0o700 })
  }

  bootstrap(origin: string) {
    const url = origin + '/openswarm/' + basename(this.release) + '/join.txt'
    return this.run(
      join(this.release, this.binary),
      'install',
      '--agent',
      'manual',
      '--release',
      url
    )
  }

  command(command: string) {
    return this.run(join(this.bin, 'openswarm'), command, '--json')
  }

  private run(file: string, ...args: string[]) {
    return spawnSync(file, args, {
      env: { HOME: this.home, PATH: '/usr/bin:/bin' },
      cwd: this.home,
      encoding: 'utf8',
      timeout: 15000,
    })
  }
}
