import { lstatSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { digest } from '../lib/protocol.js'
import { native, sdkVersion } from './native.js'

// Preview downloads are opt-in per target. Setup still probes the participant's
// host before activation. An empty list restricts builds to local pilots and CI.
const published: (keyof typeof native)[] = ['darwin-arm64', 'linux-arm64-gnu', 'linux-x64-gnu']
export const pilot = published.length === 0
export const targets = pilot ? (Object.keys(native) as (keyof typeof native)[]) : published

// Check the complete chain both before replacing current.json and once at
// server boot. A broken download should leave the page readable.
export default class Distribution {
  constructor(private directory: string) {}

  verify(id: string) {
    if (!/^[a-f0-9]{64}$/.test(id) || !lstatSync(join(this.directory, id)).isDirectory())
      throw new Error('Invalid participant release ID')
    const read = (file: string) => {
      const path = join(this.directory, id, file)
      const stat = lstatSync(path)
      if (!stat.isFile() || stat.size > 4 * 1024 * 1024)
        throw new Error('Invalid release asset ' + file)
      return readFileSync(path)
    }
    const instructions = read('join.txt')
    if (digest(instructions) !== id) throw new Error('Invalid release instructions')
    const lines = instructions.toString().split('\n')
    const manifest = read('manifest.json')
    for (const [file, bytes] of [
      ['SKILL.md', read('SKILL.md')],
      ['install.mjs', read('install.mjs')],
      ['manifest.json', manifest],
    ] as const) {
      if (!lines.includes(digest(bytes) + '  ' + file))
        throw new Error('Digest mismatch for ' + file)
    }
    const metadata = JSON.parse(manifest.toString())
    if (
      metadata.version !== 1 ||
      !/^\d+\.\d+\.\d+$/.test(metadata.cli) ||
      metadata.sdk !== sdkVersion ||
      metadata.pilot !== pilot ||
      Object.keys(metadata.platforms).length !== targets.length
    )
      throw new Error('Unexpected release manifest')
    for (const target of targets) {
      const asset = metadata.platforms[target]
      const name = 'openswarm-' + target + '.json.gz'
      if (asset.file !== name || digest(read(name)) !== asset.sha256)
        throw new Error('Digest mismatch for ' + name)
    }
    return id
  }
}
