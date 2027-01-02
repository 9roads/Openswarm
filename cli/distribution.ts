import { lstatSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { digest } from '../lib/protocol.js'

export const sdkVersion = '0.8.7'
export const platforms = {
  'darwin-arm64': ['darwin', 'arm64', 'aarch64-macos'],
  'linux-arm64-gnu': ['linux', 'arm64', 'aarch64-linux-gnu.2.31'],
  'linux-x64-gnu': ['linux', 'amd64', 'x86_64-linux-gnu.2.31'],
  'windows-x64': ['windows', 'amd64', 'x86_64-windows-gnu'],
  'windows-arm64': ['windows', 'arm64', 'aarch64-windows-gnu'],
} as const
// An empty list restricts downloads to local development and tests.
const published: (keyof typeof platforms)[] = ['darwin-arm64', 'linux-arm64-gnu', 'linux-x64-gnu']
export const pilot = published.length === 0
export const targets = pilot ? (Object.keys(platforms) as typeof published) : published

export const preview = { targets, pilot }
// Built and verified separately. Only qualified platforms go in public/openswarm.
export const windowsCandidate = {
  targets: ['windows-x64', 'windows-arm64'] satisfies typeof targets,
  pilot: true,
}

// Verify every download before activation and at boot. An incomplete
// distribution should never stop the mission board from loading.
export default class Distribution {
  constructor(
    private directory: string,
    private channel = preview
  ) {}

  static filename(target: keyof typeof platforms) {
    return 'openswarm-' + target + (platforms[target][0] === 'windows' ? '.exe' : '.bin')
  }

  verify(id: string) {
    if (!/^[a-f0-9]{64}$/.test(id) || !lstatSync(join(this.directory, id)).isDirectory())
      throw new Error('Invalid participant release ID')
    const read = (file: string, limit = 1024 * 1024) => {
      const path = join(this.directory, id, file)
      const stat = lstatSync(path)
      if (!stat.isFile() || !stat.size || stat.size > limit)
        throw new Error('Invalid release asset ' + file)
      return readFileSync(path)
    }
    const instructions = read('join.txt', 65536)
    if (digest(instructions) !== id) throw new Error('Invalid release instructions')
    const lines = instructions.toString().split('\n')
    const check = (file: string, sha256: string) => {
      const pins = lines.filter((line) => line.endsWith('  ' + file))
      if (pins.length !== 1 || pins[0] !== sha256 + '  ' + file)
        throw new Error('Digest mismatch for ' + file)
    }
    const manifest = read('manifest.json')
    check('manifest.json', digest(manifest))
    check('SKILL.md', digest(read('SKILL.md')))
    check('LICENSES.txt', digest(read('LICENSES.txt')))
    const metadata = JSON.parse(manifest.toString())
    const { targets: expected, pilot: local } = this.channel
    if (
      metadata.version !== 2 ||
      !/^\d+\.\d+\.\d+$/.test(metadata.cli) ||
      metadata.sdk !== sdkVersion ||
      !/^[a-f0-9]{64}$/.test(metadata.guest) ||
      metadata.pilot !== local ||
      Object.keys(metadata.platforms).length !== expected.length
    )
      throw new Error('Unexpected release manifest')
    for (const target of expected) {
      const asset = metadata.platforms[target]
      const name = Distribution.filename(target)
      if (asset.file !== name || digest(read(name, 96 * 1024 * 1024)) !== asset.sha256)
        throw new Error('Digest mismatch for ' + name)
      check(name, asset.sha256)
    }
    return id
  }
}
