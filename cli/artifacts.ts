import {
  createReadStream,
  createWriteStream,
  existsSync,
  lstatSync,
  unlinkSync,
  writeFileSync,
  linkSync,
} from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import { join, resolve, dirname } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { MissionInfo, ArtifactPointer } from '../lib/protocol.js'
import { type Client, createTrustedUrl, RequestError } from './client.js'
import type { Session, AttemptState } from '../types/cli.js'
import type { Git } from './git.js'
import { save, read } from './workspace.js'

export class ArtifactClient {
  private async hash(path: string) {
    const hasher = createHash('sha256')
    for await (const chunk of createReadStream(path)) hasher.update(chunk)
    return hasher.digest('hex')
  }

  constructor(
    private api: Client,
    private path: string,
    private git: Git,
    private info: MissionInfo
  ) {}

  private async upload(file: string): Promise<ArtifactPointer> {
    if (!this.info.artifactPath) throw new Error('This mission does not accept artifacts')
    const stats = lstatSync(file)
    if (!stats.isFile() || stats.size < 1 || stats.size > 512 * 1024 * 1024)
      throw new Error('Invalid artifact size')
    const sha256 = await this.hash(file)
    const size = stats.size
    const mediaType = 'application/octet-stream'
    const state = join(this.git.common, 'swarm-upload-' + sha256)
    const endpoint = this.path + '/artifacts'
    const resume = existsSync(state)
    const session = resume
      ? read<Session>(state)
      : await this.api.request<Session>(endpoint, { sha256, size, mediaType })
    save(state, session)
    const url = new URL(session.url)
    createTrustedUrl(url.origin)
    // fake-gcs-server closes an upload on a zero-byte status probe. The
    // local emulator resumes at the last acknowledged offset. GCS can also
    // recover when an acknowledgement was lost.
    let offset = session.uploaded ? size : (session.offset ?? 0)
    if (resume && !session.uploaded && url.protocol === 'https:') {
      const check = await fetch(url, {
        method: 'PUT',
        redirect: 'manual',
        signal: AbortSignal.timeout(30000),
        headers: { 'Content-Range': 'bytes */' + size, 'Content-Length': '0' },
      })
      if (check.status === 308) offset = Number(check.headers.get('range')?.split('-')[1] ?? -1) + 1
      else if (check.ok) offset = size
      else if (check.status === 404 || check.status === 410) {
        // A completed session can disappear. Resolve through the control plane first.
        offset = size
      } else throw new Error('Could not resume artifact upload')
    }
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > size)
      throw new Error('Invalid upload offset')
    while (offset < size) {
      const end = Math.min(offset + 8 * 1024 * 1024, size) - 1
      const request: RequestInit & { duplex: 'half' } = {
        method: 'PUT',
        redirect: 'manual',
        duplex: 'half',
        headers: {
          'Content-Type': mediaType,
          'Content-Length': String(end - offset + 1),
          'Content-Range': `bytes ${offset}-${end}/${size}`,
        },
        body: Readable.toWeb(createReadStream(file, { start: offset, end })) as RequestInit['body'],
        signal: AbortSignal.timeout(120000),
      }
      const response = await fetch(url, request)
      if (response.ok && end === size - 1) break
      const sent = Number(response.headers.get('range')?.split('-')[1])
      if (response.status !== 308 || !Number.isSafeInteger(sent) || sent < offset || sent > end)
        throw new Error('Interrupted upload. Run artifact add again to resume.')
      offset = sent + 1
      save(state, { ...session, offset })
    }
    save(state, { ...session, uploaded: true })
    const pointer = await this.api
      .request<ArtifactPointer | { id: string; state: string }>(
        endpoint + '/' + session.id + '/complete',
        {}
      )
      .catch((error) => {
        // Discard a terminal session only. A timeout may follow a successful copy.
        if (error instanceof RequestError && [404, 409, 422].includes(error.status))
          unlinkSync(state)
        throw error
      })
    if ('state' in pointer)
      throw new Error(
        'Artifact ' + session.id + ' is verifying. Run this command again after reconciliation.'
      )
    if (pointer.sha256 !== sha256 || pointer.size !== size)
      throw new Error('Verification did not complete')
    unlinkSync(state)
    return pointer
  }

  async add(file: string) {
    if (!this.info.artifactPath) throw new Error('This mission does not accept artifacts')
    const target = join(this.git.root, this.info.artifactPath)
    if (existsSync(target)) throw new Error('Move the existing pointer first')
    const pointer = await this.upload(resolve(file))
    writeFileSync(target, JSON.stringify(pointer) + '\n', { flag: 'wx' })
    return pointer
  }

  async get(id: string, file: string) {
    const info = await this.api.request<ArtifactPointer & { url: string }>(
      this.path + '/artifacts/' + encodeURIComponent(id)
    )
    const url = new URL(info.url)
    createTrustedUrl(url.origin)
    if (!Number.isSafeInteger(info.size) || info.size < 1 || info.size > 512 * 1024 * 1024)
      throw new Error('Invalid download size')
    if (existsSync(file)) throw new Error('Destination exists')
    const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(180000) })
    if (!response.ok || !response.body) throw new Error('Could not download artifact')
    const tmp = join(dirname(resolve(file)), '.swarm-' + randomUUID())
    const hash = createHash('sha256')
    let bytes = 0
    try {
      await pipeline(
        Readable.fromWeb(response.body),
        async function* (stream) {
          for await (const chunk of stream) {
            bytes += chunk.length
            if (bytes > info.size) throw new Error('Download exceeds declared size')
            hash.update(chunk)
            yield chunk
          }
        },
        createWriteStream(tmp, { mode: 0o600, flags: 'wx' })
      )
      if (bytes !== info.size || hash.digest('hex') !== info.sha256)
        throw new Error('Digest mismatch')
      if (existsSync(file)) throw new Error('Destination exists')
      linkSync(tmp, file)
    } finally {
      if (existsSync(tmp)) unlinkSync(tmp)
    }
    return { path: resolve(file), sha256: info.sha256 }
  }

  async externalize(state: AttemptState, tip: string) {
    if (!this.info.artifactPath) throw new Error('This mission does not accept artifacts')
    const name = this.info.artifactPath
    const file = join(this.git.root, name)
    if (
      this.git.run(['rev-list', '--parents', '-1', tip]).trim() !== tip + ' ' + state.base ||
      this.git.run(['status', '--porcelain']) ||
      lstatSync(file).size <= 2 * 1024 * 1024 ||
      !this.git.run(['ls-tree', tip, '--', name]).startsWith('100644 blob ')
    )
      throw new Error('Expected a clean single commit containing oversized ' + name)
    const pointer = await this.upload(file)
    if (!lstatSync(file).isFile() || (await this.hash(file)) !== pointer.sha256)
      throw new Error('Artifact changed during upload')
    const content = JSON.stringify(pointer) + '\n'
    const blob = this.git.run(['hash-object', '-w', '--stdin'], { input: content }).trim()
    const index = join(this.git.common, 'swarm-index-' + randomUUID())
    const env = { GIT_INDEX_FILE: index }
    try {
      this.git.run(['read-tree', tip], { env })
      this.git.run(['update-index', '--cacheinfo', '100644', blob, name], { env })
      const tree = this.git.run(['write-tree'], { env }).trim()
      const { original } = this.git.squash(state, tip, tree)
      process.stderr.write('Original commit saved at ' + original + '\n')
      this.git.run(['read-tree', tree])
      writeFileSync(file, content)
    } finally {
      if (existsSync(index)) unlinkSync(index)
    }
  }
}
