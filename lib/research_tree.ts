import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { digest, limits, oidPattern, secretPattern } from './protocol.js'
import type { FilePolicy, LfsObject, ResearchFile } from '../types/protocol.js'

export const attributes = 'data/** filter=lfs diff=lfs merge=lfs -text\n'
export const researchLimits = {
  files: 24,
  depth: 4,
  path: 240,
  text: 128 * 1024,
  inline: 1024 * 1024,
  lfs: 4,
  object: 512 * 1024 * 1024,
}
const pythonFiles = ['__init__.py', '__main__.py']
export const researchPolicy: FilePolicy = {
  version: 1,
  digest: digest(JSON.stringify({ version: 1, attributes, ...researchLimits, pythonFiles })),
}

// One canonical, byte-sorted description of the entire committed snapshot.
// Use exactly the same identity at preflight, reservation, admission and restore.
export default class ResearchTree {
  constructor(readonly entries: ResearchFile[]) {}

  static accepts(policy: FilePolicy | undefined) {
    return isDeepStrictEqual(policy, researchPolicy)
  }

  static describe(path: string, bytes: Buffer): ResearchFile {
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
    const entry: ResearchFile = {
      path,
      mode: '100644',
      blob: createHash('sha1')
        .update('blob ' + bytes.length + '\0')
        .update(bytes)
        .digest('hex'),
      sha256: digest(bytes),
      bytes: bytes.length,
    }
    if (path.startsWith('data/')) {
      const match =
        /^version https:\/\/git-lfs\.github\.com\/spec\/v1\noid sha256:([a-f0-9]{64})\nsize ([1-9][0-9]{0,8})\n$/.exec(
          text
        )
      if (!match || Number(match[2]) > researchLimits.object) throw new Error('Invalid LFS pointer')
      entry.lfs = { oid: match[1], size: Number(match[2]) }
    } else if (
      /(?![\t\n\r])\p{Cc}/u.test(text) ||
      secretPattern.test(text) ||
      /^\s*version https?:\/\/(?:git-lfs\.github\.com|hawser\.github\.com)\//.test(text)
    )
      throw new Error('Unsafe research text')
    return entry
  }

  #checkPaths(allowed: string[]) {
    if (!this.entries.length || this.entries.length > researchLimits.files) return false
    const names = new Map<string, string>()
    const files = new Set<string>()
    let previous = ''
    let total = 0
    let pointers = 0
    const sizes = new Map<string, number>()
    for (const entry of this.entries) {
      const { path, mode, bytes, blob, sha256, lfs } = entry
      const parts = path.split('/')
      if (
        path <= previous ||
        mode !== '100644' ||
        !oidPattern.test(blob) ||
        !/^[0-9a-f]{64}$/.test(sha256) ||
        !Number.isSafeInteger(bytes) ||
        bytes < 0 ||
        Buffer.byteLength(path) > researchLimits.path ||
        parts.length > researchLimits.depth + 1 ||
        secretPattern.test(path)
      )
        return false
      previous = path
      total += bytes
      if (total > researchLimits.inline) return false
      if (path === '.gitattributes') {
        if (!isDeepStrictEqual(entry, ResearchTree.describe(path, Buffer.from(attributes))))
          return false
      } else {
        for (const [i, part] of parts.entries()) {
          const packageFile =
            parts[0] === 'research' && i === parts.length - 1 && pythonFiles.includes(part)
          if (
            (!packageFile && !/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(part)) ||
            part.endsWith('.') ||
            /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)
          )
            return false
          const current = parts.slice(0, i + 1).join('/')
          const folded = current.toLowerCase()
          if (files.has(current) || (names.has(folded) && names.get(folded) !== current))
            return false
          names.set(folded, current)
        }
        if (parts.length === 1) {
          if (!allowed.includes(path) || bytes > limits.record || bytes < 2) return false
        } else if (!['research', 'data'].includes(parts[0]) || bytes > researchLimits.text)
          return false
      }
      files.add(path)
      if (path.startsWith('data/')) {
        if (
          !lfs ||
          ++pointers > researchLimits.lfs ||
          !Number.isSafeInteger(lfs.size) ||
          lfs.size < 1 ||
          lfs.size > researchLimits.object ||
          !/^[a-f0-9]{64}$/.test(lfs.oid)
        )
          return false
        if (sizes.has(lfs.oid) && sizes.get(lfs.oid) !== lfs.size) return false
        sizes.set(lfs.oid, lfs.size)
        const pointer =
          'version https://git-lfs.github.com/spec/v1\noid sha256:' +
          lfs.oid +
          '\nsize ' +
          lfs.size +
          '\n'
        if (!isDeepStrictEqual(entry, ResearchTree.describe(path, Buffer.from(pointer))))
          return false
      } else if (lfs) return false
    }
    // Count directories even when Git reuses identical subtrees. Include
    // .gitattributes, the root tree and the commit in the walk budget.
    return (
      names.size + 3 <= limits.objects && files.has('swarm.json') && files.has('.gitattributes')
    )
  }

  valid(allowed: string[], records?: Record<string, string>) {
    if (!this.#checkPaths(allowed)) return false
    if (!records) return true
    const control = this.entries.filter((entry) => allowed.includes(entry.path))
    try {
      return (
        control.length === Object.keys(records).length &&
        control.every(
          (entry) =>
            Object.hasOwn(records, entry.path) &&
            isDeepStrictEqual(
              entry,
              ResearchTree.describe(entry.path, Buffer.from(records[entry.path]))
            )
        )
      )
    } catch {
      return false
    }
  }

  get identity() {
    return digest(
      JSON.stringify(
        this.entries.map((e) => [
          e.path,
          e.mode,
          e.blob,
          e.sha256,
          e.bytes,
          e.lfs?.oid,
          e.lfs?.size,
        ])
      )
    )
  }

  get objects(): LfsObject[] {
    const unique = new Map<string, LfsObject>()
    for (const { lfs } of this.entries) if (lfs) unique.set(lfs.oid, lfs)
    return [...unique.values()]
  }

  get inputs() {
    return this.entries.filter((entry) => entry.path !== 'swarm.json')
  }
}
