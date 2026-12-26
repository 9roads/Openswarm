import { createHash } from 'node:crypto'
import { deflateSync } from 'node:zlib'
import { digest, limits, secretPattern } from '#lib/protocol'
import ResearchTree from '#lib/research_tree'
import SwarmException from '#exceptions/swarm_exception'
import type { Snapshot } from '#types/screening'

// Build only the objects reachable from the reviewed snapshot. No checkout,
// shell, client-supplied pack, deltas or repository reads are involved.
export default class ScreenedCommit {
  readonly tree: string
  readonly manifest: ResearchTree
  readonly controls: Record<string, string>
  readonly oid: string
  #objects = new Map<string, { type: number; bytes: Buffer }>()

  constructor(
    readonly snapshot: Snapshot,
    base: string | null,
    controls: string[]
  ) {
    const { commit, files } = snapshot
    const paths = Object.keys(files).sort()
    const invalid = new SwarmException('invalid_snapshot', 422)
    if (
      Buffer.byteLength(commit) > limits.record ||
      secretPattern.test(commit) ||
      commit.includes('\0') ||
      !commit.isWellFormed()
    )
      throw invalid
    try {
      this.manifest = new ResearchTree(
        paths.map((path) => {
          if (!files[path].isWellFormed()) throw invalid
          return ResearchTree.describe(path, Buffer.from(files[path]))
        })
      )
    } catch {
      throw invalid
    }
    if (!this.manifest.valid(controls)) throw invalid
    this.controls = Object.fromEntries(
      paths.filter((path) => controls.includes(path)).map((path) => [path, files[path]])
    )
    const root = this.#directory('', paths)
    const identity = /^[^<>\p{Cc}]+ <[^<>\p{Cc}]*> (?:0|[1-9][0-9]{0,10}) [+-][0-9]{4}$/u
    const headers = commit.split('\n\n', 1)[0].split('\n')
    const committer = headers.pop()
    const author = headers.pop()
    if (
      !commit.includes('\n\n') ||
      headers.length !== (base === null ? 1 : 2) ||
      headers[0] !== 'tree ' + root ||
      (base !== null && headers[1] !== 'parent ' + base) ||
      !author?.startsWith('author ') ||
      !committer?.startsWith('committer ') ||
      !identity.test(author.slice(7)) ||
      !identity.test(committer.slice(10))
    )
      throw invalid
    this.tree = digest(this.#objects.get(root)!.bytes)
    this.oid = this.#add('commit', Buffer.from(commit))
  }

  #add(kind: 'blob' | 'tree' | 'commit', bytes: Buffer) {
    const oid = createHash('sha1')
      .update(kind + ' ' + bytes.length + '\0')
      .update(bytes)
      .digest('hex')
    const type = { commit: 1, tree: 2, blob: 3 }[kind]
    this.#objects.set(oid, { type, bytes })
    return oid
  }

  #directory(prefix: string, paths: string[]): string {
    const entries = new Map<string, Buffer>()
    for (const path of paths) {
      const name = path.slice(prefix.length).split('/')[0]
      const dir = path !== prefix + name
      // Git orders a directory as though its name ends with a slash.
      const key = name + (dir ? '/' : '')
      if (entries.has(key)) continue
      const oid = dir
        ? this.#directory(
            prefix + key,
            paths.filter((p) => p.startsWith(prefix + key))
          )
        : this.#add('blob', Buffer.from(this.snapshot.files[path]))
      entries.set(
        key,
        Buffer.concat([
          Buffer.from((dir ? '40000 ' : '100644 ') + name + '\0'),
          Buffer.from(oid, 'hex'),
        ])
      )
    }
    const bytes = Buffer.concat([...entries.keys()].sort().map((key) => entries.get(key)!))
    if (bytes.length > (prefix ? 8192 : 4096)) throw new SwarmException('oversized_tree', 422)
    return this.#add('tree', bytes)
  }

  pack() {
    const header = Buffer.alloc(12)
    header.write('PACK')
    header.writeUInt32BE(2, 4)
    header.writeUInt32BE(this.#objects.size, 8)
    const parts = [header as Buffer]
    for (const { type, bytes } of this.#objects.values()) {
      let size = bytes.length
      const encoded = [(type << 4) | (size & 15)]
      size >>>= 4
      while (size) {
        encoded[encoded.length - 1] |= 128
        encoded.push(size & 127)
        size >>>= 7
      }
      parts.push(Buffer.from(encoded), deflateSync(bytes, { level: 1 }))
    }
    const body = Buffer.concat(parts)
    return Buffer.concat([body, createHash('sha1').update(body).digest()])
  }
}
