// Downloaded as a standalone, checksummed install.mjs. Only Node built-ins may
// run before the release, SDK and platform binaries have all been verified.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { opendir } from 'node:fs/promises'
import { homedir, release as osRelease } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { gunzipSync } from 'node:zlib'

class ParticipantInstaller {
  #linked(file: string, target: string) {
    const stat = lstatSync(file, { throwIfNoEntry: false })
    if (!stat) return false
    if (!stat.isSymbolicLink() || readlinkSync(file) !== target)
      throw new Error('Refusing to replace unrelated installation at ' + file)
    return true
  }

  #hash(value: Buffer | string) {
    return createHash('sha256').update(value).digest('hex')
  }

  // Compare the complete tree, including the SDK and native binding. An extra
  // package under cli/node_modules could shadow a verified dependency.
  async #verified(
    directory: string,
    expected: Map<string, string[]>,
    mode: (file: string) => number
  ) {
    const folders = new Set<string>()
    for (const file of expected.keys()) {
      for (let dir = dirname(file); dir !== '.' && !folders.has(dir); dir = dirname(dir))
        folders.add(dir)
    }
    const pending = ['.']
    let found = 0
    while (pending.length) {
      const dir = pending.pop()!
      const path = join(directory, dir)
      const stat = lstatSync(path, { throwIfNoEntry: false })
      if (!stat?.isDirectory() || stat.uid !== process.getuid?.() || (stat.mode & 0o7777) !== 0o700)
        return false
      for await (const entry of await opendir(path)) {
        const file = join(dir, entry.name)
        if (folders.has(file)) {
          pending.push(file)
          continue
        }
        const digests = expected.get(file)
        if (!digests) return false
        const member = join(directory, file)
        const info = lstatSync(member, { throwIfNoEntry: false })
        if (
          !info?.isFile() ||
          info.uid !== process.getuid?.() ||
          info.nlink !== 1 ||
          (info.mode & 0o7777) !== mode(file) ||
          info.size > 96 * 1024 * 1024 ||
          !digests.includes(this.#hash(readFileSync(member)))
        )
          return false
        found++
      }
    }
    return found === expected.size
  }

  async #download(url: URL, max: number) {
    const response = await fetch(url, { signal: AbortSignal.timeout(180000), redirect: 'error' })
    if (!response.ok || !response.body) throw new Error('Could not download ' + url.pathname)
    const chunks: Uint8Array[] = []
    let size = 0
    for await (const chunk of response.body) {
      size += chunk.length
      if (size > max) throw new Error('Download too large')
      chunks.push(chunk)
    }
    return Buffer.concat(chunks)
  }

  async install() {
    const {
      values: { agent, local, release },
    } = parseArgs({
      options: {
        agent: { type: 'string' },
        local: { type: 'boolean' },
        release: { type: 'string' },
      },
    })
    if (!process.versions.node.startsWith('24.')) throw new Error('Install Node.js 24')
    if (!local && (!agent || !release))
      throw new Error('Expected --release JOIN_TXT_URL --agent CLIENT')
    if (local && (release !== undefined || basename(import.meta.filename) !== 'install.js'))
      throw new Error('Use scripts/install-cli.sh for a local build')
    if (agent !== undefined && !['codex', 'claude', 'agents', 'manual'].includes(agent))
      throw new Error('Use --agent codex, claude, agents or manual')
    // Setup runs with a clean environment. Refuse an override that would make
    // the participant's next invocation fail immediately after activation.
    if (agent) {
      const override = Object.keys(process.env).find((key) => /^(MSB_|NAPI_RS_)/.test(key))
      if (override) throw new Error('Unset the conflicting ' + override + ' setting before setup')
    }
    if (/microsoft/i.test(osRelease()) || process.env.WSL_INTEROP)
      throw new Error('A native host with virtualization is required')
    const platform =
      process.platform + '-' + process.arch + (process.platform === 'linux' ? '-gnu' : '')
    if (!['darwin-arm64', 'linux-arm64-gnu', 'linux-x64-gnu'].includes(platform))
      throw new Error('Unsupported OpenSwarm platform')
    if (
      process.platform === 'linux' &&
      !(process.report.getReport() as { header: { glibcVersionRuntime?: string } }).header
        .glibcVersionRuntime
    )
      throw new Error('OpenSwarm requires glibc on Linux')

    process.umask(0o077)
    const prefix = resolve((local && process.env.PREFIX) || join(homedir(), '.local'))
    const destination = join(prefix, 'share', 'openswarm')
    const current = join(destination, 'current')
    const releases = join(destination, 'releases')
    const launcher = join(prefix, 'bin', 'openswarm')
    const skill = join(current, 'openswarm')
    const links = new Map([[launcher, join(current, 'cli', 'openswarm.js')]])
    if (agent && agent !== 'manual') {
      const personal = agent === 'claude' ? '.claude' : '.agents'
      links.set(join(homedir(), personal, 'skills', 'openswarm'), skill)
    }
    for (const [file, target] of links) this.#linked(file, target)
    const previous = lstatSync(current, { throwIfNoEntry: false })
    const active = previous?.isSymbolicLink() ? readlinkSync(current) : undefined
    if (previous && (!active || dirname(active) !== releases))
      throw new Error('Unexpected OpenSwarm installation at ' + current)

    const build = join(import.meta.dirname, '..', 'public', 'openswarm')
    const source = release ? new URL(release) : undefined
    const loopback = source && ['127.0.0.1', 'localhost', '[::1]'].includes(source.hostname)
    if (
      source &&
      ((source.protocol !== 'https:' && !(loopback && source.protocol === 'http:')) ||
        source.username ||
        source.password ||
        source.search ||
        source.hash ||
        !/^\/openswarm\/[a-f0-9]{64}\/join\.txt$/.test(source.pathname))
    )
      throw new Error('Expected an HTTPS release URL or a loopback pilot')
    const id = source
      ? source.pathname.split('/')[2]
      : JSON.parse(readFileSync(join(build, 'current.json'), 'utf8')).release
    if (!/^[a-f0-9]{64}$/.test(id)) throw new Error('Invalid release ID')
    const folder = source ? import.meta.dirname : join(build, id)
    const instructions = source
      ? await this.#download(source, 64 * 1024)
      : readFileSync(join(folder, 'join.txt'))
    if (this.#hash(instructions) !== id) throw new Error('Invalid release instructions')
    const checked = (name: string) => {
      const file = join(folder, name)
      const stat = lstatSync(file)
      if (!stat.isFile() || stat.size > 1024 * 1024) throw new Error('Invalid ' + name)
      const bytes = readFileSync(file)
      if (
        !instructions
          .toString()
          .split('\n')
          .includes(this.#hash(bytes) + '  ' + name)
      )
        throw new Error('Digest mismatch for ' + name)
      return bytes
    }
    checked('install.mjs')
    const skillBytes = checked('SKILL.md')
    const manifest = JSON.parse(checked('manifest.json').toString())
    if (
      manifest.version !== 1 ||
      !/^\d+\.\d+\.\d+$/.test(manifest.cli) ||
      !/^\d+\.\d+\.\d+$/.test(manifest.sdk) ||
      (!local && !loopback && manifest.pilot !== false)
    )
      throw new Error('Unsupported or unqualified participant release')
    const asset = manifest.platforms[platform]
    if (asset?.file !== 'openswarm-' + platform + '.json.gz')
      throw new Error('The OpenSwarm release does not support ' + platform)
    const bundle = source
      ? await this.#download(new URL(asset.file, source), 4 * 1024 * 1024)
      : readFileSync(join(folder, asset.file))
    if (this.#hash(bundle) !== asset.sha256) throw new Error('Invalid OpenSwarm archive digest')
    const archive = JSON.parse(gunzipSync(bundle, { maxOutputLength: 8 * 1024 * 1024 }).toString())
    if (
      archive.platform !== platform ||
      !Array.isArray(archive.files) ||
      archive.files.length > 1024
    )
      throw new Error('Invalid OpenSwarm archive')

    for (const dir of [destination, releases]) {
      mkdirSync(dir, { recursive: true })
      const stat = lstatSync(dir)
      if (!stat.isDirectory() || stat.uid !== process.getuid?.() || stat.mode & 0o022)
        throw new Error('Unsafe OpenSwarm installation directory ' + dir)
    }
    const name = '@superradcompany/microsandbox-' + platform
    const root = 'node_modules/' + name
    const main = 'microsandbox.' + platform + '.node'
    const firmware =
      process.platform === 'darwin' ? 'lib/libkrunfw.5.dylib' : 'lib/libkrunfw.so.5.6.1'
    const files = [main, 'bin/msb', firmware]
    const mode = (file: string) =>
      file === 'cli/openswarm.js' || file === root + '/bin/msb' ? 0o700 : 0o600
    const contents = new Map<string, string>()
    for (const entry of archive.files) {
      if (!Array.isArray(entry) || entry.length !== 2 || typeof entry[1] !== 'string')
        throw new Error('Expected a regular release file')
      const [file, text] = entry
      if (
        typeof file !== 'string' ||
        file.split('/').some((part) => !/^[a-zA-Z0-9@][a-zA-Z0-9@._-]*$/.test(part)) ||
        contents.has(file) ||
        file === 'release.json' ||
        file.startsWith(root + '/')
      )
        throw new Error('Unsafe path in OpenSwarm archive')
      contents.set(file, text)
    }
    if (!contents.has('cli/openswarm.js')) throw new Error('Missing OpenSwarm executable')
    if (!Buffer.from(contents.get('openswarm/SKILL.md') ?? '').equals(skillBytes))
      throw new Error('Skill mismatch')
    contents.set(
      root + '/package.json',
      JSON.stringify({ name, version: manifest.sdk, main, license: 'Apache-2.0' })
    )
    const receipt = (setup: boolean) =>
      JSON.stringify({
        release: id,
        platform,
        cli: manifest.cli,
        sdk: manifest.sdk,
        sha256: asset.sha256,
        setup,
      })
    const reusable = async () => {
      if (!active || !basename(active).startsWith('cli-' + id + '-')) return false
      const expected = new Map<string, string[]>()
      for (const [file, text] of contents) expected.set(file, [this.#hash(text)])
      for (const file of files) expected.set(root + '/' + file, [archive.native[file]])
      // Local contract installs may omit setup. Never mistake one for a
      // participant installation that has already passed the VM probe.
      const receipts = [this.#hash(receipt(true))]
      if (!agent) receipts.push(this.#hash(receipt(false)))
      expected.set('release.json', receipts)
      return this.#verified(active, expected, mode)
    }
    const prepare = async (stage: string) => {
      const write = (file: string, bytes: Buffer | string) => {
        const path = join(stage, file)
        mkdirSync(dirname(path), { recursive: true })
        writeFileSync(path, bytes, { flag: 'wx', mode: mode(file) })
      }
      for (const [file, text] of contents) write(file, text)
      let tar: ((...args: string[]) => Buffer) | undefined
      if (source) {
        const url = new URL(
          'https://registry.npmjs.org/' +
            name +
            '/-/microsandbox-' +
            platform +
            '-' +
            manifest.sdk +
            '.tgz'
        )
        const input = await this.#download(url, 96 * 1024 * 1024)
        if ('sha512-' + createHash('sha512').update(input).digest('base64') !== archive.integrity)
          throw new Error('Microsandbox native package integrity mismatch')
        // Never let an archive choose a destination. Read only the pinned binary
        // names on stdout, then verify every byte before creating our own files.
        tar = (...args) =>
          execFileSync('tar', args, {
            input,
            env: { PATH: '/usr/bin:/bin' },
            maxBuffer: 96 * 1024 * 1024,
            timeout: 60000,
          })
        const entries = tar('-tzf', '-').toString().trimEnd().split('\n').sort()
        const listing = tar('-tzvf', '-').toString().trimEnd().split('\n')
        const expected = [...files, 'package.json'].map((file) => 'package/' + file).sort()
        if (
          entries.length !== expected.length ||
          entries.some((file, i) => file !== expected[i]) ||
          listing.some((line) => !line.startsWith('-'))
        )
          throw new Error('Unexpected file in native package')
      }
      for (const file of files) {
        const bytes = tar
          ? tar('-xOzf', '-', 'package/' + file)
          : readFileSync(join(import.meta.dirname, '..', '..', root, file))
        if (this.#hash(bytes) !== archive.native[file])
          throw new Error('Invalid Microsandbox binary ' + file)
        write(root + '/' + file, bytes)
      }
      const check = (command: string) =>
        execFileSync(process.execPath, [join(stage, 'cli', 'openswarm.js'), command, '--json'], {
          cwd: stage,
          stdio: ['ignore', 'pipe', 'inherit'],
          timeout: command === 'setup' ? 900000 : 30000,
          env: {
            PATH: process.env.PATH,
            HOME: homedir(),
            DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS,
            XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR,
          },
        })
      if (JSON.parse(check('--version').toString()).version !== manifest.cli)
        throw new Error('The executable version does not match the release')
      // Trusted local contract tests can install without booting a VM. A public
      // installation always qualifies the runtime before changing current.
      if (agent) check('setup')
      write('release.json', receipt(Boolean(agent)))
    }
    const stage = (await reusable()) ? undefined : mkdtempSync(join(releases, 'cli-' + id + '-'))
    const created: string[] = []
    try {
      if (stage) await prepare(stage)
      if (lstatSync(current, { throwIfNoEntry: false })?.ino !== previous?.ino)
        throw new Error('Another installation changed the active release')
      for (const [file, target] of links) {
        if (this.#linked(file, target)) continue
        mkdirSync(dirname(file), { recursive: true })
        symlinkSync(target, file)
        created.push(file)
      }
      if (stage) symlinkSync(stage, stage + '.current')
      if (lstatSync(current, { throwIfNoEntry: false })?.ino !== previous?.ino)
        throw new Error('Another installation changed the active release')
      if (stage) renameSync(stage + '.current', current)
    } catch (error) {
      for (const file of created) {
        if (lstatSync(current, { throwIfNoEntry: false })?.ino !== previous?.ino) break
        if (
          lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink() &&
          readlinkSync(file) === links.get(file)
        )
          unlinkSync(file)
      }
      if (stage) {
        rmSync(stage + '.current', { force: true })
        rmSync(stage, { recursive: true, force: true })
      }
      throw error
    }
    console.log('Installed ' + launcher)
    if (agent) console.log('OpenSwarm skill: ' + join(skill, 'SKILL.md'))
  }
}

await new ParticipantInstaller().install()
