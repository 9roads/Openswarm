import { createHash } from 'node:crypto'
import { Client } from './client.js'
import { researchLimits } from '../lib/research_tree.js'
import type { Guest } from '../types/guest.js'
import type { LfsObject, MissionInfo } from '../types/protocol.js'
import { slug, uuid } from './workspace.js'
import { GuestRejected, OutcomeUnknown } from './guest.js'

// A response from a mission may authorize a single storage path. It must not
// turn into an arbitrary HTTP request from the participant's computer.
export class StorageTarget {
  readonly bucket: string
  readonly origin: string

  constructor(private info: Pick<MissionInfo, 'storage' | 'slug'>) {
    if (!info.storage) throw new Error('No permitted storage endpoint')
    const { bucket, origin } = info.storage
    const url = Client.trustedUrl(origin)
    const local = url.protocol === 'http:' && new URL(Client.origin).protocol === 'http:'
    if (
      (!local && origin !== 'https://storage.googleapis.com') ||
      url.origin !== origin ||
      typeof bucket !== 'string' ||
      !/^[a-z0-9][a-z0-9._-]{1,220}[a-z0-9]$/.test(bucket) ||
      !slug.test(info.slug)
    )
      throw new Error('Unexpected storage endpoint')
    this.bucket = bucket
    this.origin = origin
  }

  #url(input: string) {
    const url =
      typeof input === 'string' &&
      input.length <= 32768 &&
      !/\s/.test(input) &&
      URL.canParse(input) &&
      new URL(input)
    if (!url || url.origin !== this.origin || url.username || url.password || url.hash)
      throw new Error('Unexpected storage URL')
    return url
  }

  session(input: string, id: string) {
    const url = this.#url(input)
    const params = url.searchParams
    if (
      typeof id !== 'string' ||
      !uuid.test(id) ||
      url.pathname !== '/upload/storage/v1/b/' + this.bucket + '/o' ||
      params.getAll('name').length !== 1 ||
      params.get('name') !== 'staging/' + this.info.slug + '/' + id ||
      params.getAll('uploadType').length !== 1 ||
      params.get('uploadType') !== 'resumable' ||
      params.getAll('upload_id').length !== 1 ||
      !params.get('upload_id')
    )
      throw new Error('Unexpected upload session')
    return url
  }

  upload(input: string) {
    const url = this.#url(input)
    const prefix = '/' + this.bucket + '/staging/' + this.info.slug + '/'
    if (
      !url.pathname.startsWith(prefix) ||
      !uuid.test(url.pathname.slice(prefix.length)) ||
      url.searchParams.getAll('X-Goog-Algorithm').length !== 1 ||
      url.searchParams.get('X-Goog-Algorithm') !== 'GOOG4-RSA-SHA256'
    )
      throw new Error('Unexpected LFS upload URL')
    return url
  }

  download(input: string, id?: string) {
    const url = this.#url(input)
    const key = 'protected/' + this.info.slug + '/'
    const prefix =
      url.protocol === 'http:'
        ? '/storage/v1/b/' + this.bucket + '/o/' + encodeURIComponent(key)
        : '/' + this.bucket + '/' + key
    const artifact = url.pathname.slice(prefix.length)
    const generation = url.searchParams.getAll('generation')
    if (
      !url.pathname.startsWith(prefix) ||
      !uuid.test(artifact) ||
      (id !== undefined && artifact !== id) ||
      generation.length !== 1 ||
      !/^[1-9][0-9]{0,19}$/.test(generation[0])
    )
      throw new Error('Expected the pinned storage generation')
    return url
  }
}

// The guest can only name a worktree file or its own Git LFS cache object.
// Neither signed storage URLs nor filesystem paths from the host cross this channel.
export class GuestTransfer {
  constructor(
    private guest: Guest,
    private path: string,
    private kind: 'lfs' | 'file' | 'record' = 'file'
  ) {}

  get root() {
    return this.kind === 'lfs' ? this.guest.repo : this.guest.root
  }

  #command(action: string, ...args: string[]) {
    return [
      '/opt/openswarm/bin/python3',
      '-I',
      '-B',
      '/opt/openswarm/transfer.py',
      action,
      this.root,
      this.kind,
      this.path,
      ...args,
    ]
  }

  async probe(blob?: string): Promise<LfsObject | null> {
    const data = await this.guest.run(this.#command('probe', blob ?? ''), {
      cwd: this.root,
      max: 256,
    })
    const file = JSON.parse(data.toString('utf8')) as LfsObject | null
    if (file === null) return file
    this.#validate(file)
    return { oid: file.oid, size: file.size }
  }

  #validate({ oid, size }: LfsObject) {
    if (
      typeof oid !== 'string' ||
      !/^[a-f0-9]{64}$/.test(oid) ||
      !Number.isSafeInteger(size) ||
      size < 1 ||
      size > researchLimits.object
    )
      throw new Error('Invalid transfer size or digest')
  }

  // Pull the next frame only after storage consumed the previous one. Verify
  // the complete stream before yielding its last bytes, even on a resumed PUT.
  async *chunks(file: LfsObject) {
    this.#validate(file)
    const hash = createHash('sha256')
    const frame = 8 * 1024 * 1024
    for (let offset = 0; offset < file.size; offset += frame) {
      const length = Math.min(file.size - offset, frame)
      const args = this.#command('read', String(offset), String(length), String(file.size))
      const bytes = await this.guest.run(args, { cwd: this.root, max: length })
      if (bytes.length !== length) throw new Error('Invalid transfer frame')
      hash.update(bytes)
      if (offset + length === file.size && hash.digest('hex') !== file.oid)
        throw new Error('Guest file changed during upload')
      yield bytes
    }
  }

  async receive(file: LfsObject, body: AsyncIterable<Uint8Array> | Uint8Array[], expect?: string) {
    this.#validate(file)
    const command = this.#command('receive', String(file.size), file.oid, expect ?? '')
    const child = await this.guest.stream(command, {
      pipe: true,
      cwd: this.root,
      timeoutMs: this.guest.timeoutMs,
    })
    let confirmed = false
    let exited = false
    try {
      const sink = await child.takeStdin()
      if (!sink) throw new GuestRejected('Missing guest input stream')
      let outcome
      try {
        const hash = createHash('sha256')
        let bytes = 0
        for await (const chunk of body) {
          bytes += chunk.length
          if (bytes > file.size) throw new GuestRejected('Download exceeds declared size')
          hash.update(chunk)
          for (let start = 0; start < chunk.length; start += 65536)
            await sink.write(chunk.subarray(start, start + 65536))
        }
        if (bytes !== file.size || hash.digest('hex') !== file.oid)
          throw new GuestRejected('Download digest mismatch')
        confirmed = true
        await sink.write('!')
      } finally {
        await sink.close()
        // Give a partial transfer a chance to remove its guest staging file
        // after EOF. The SDK command deadline bounds this wait.
        outcome = await child.wait()
        exited = true
      }
      if (!outcome.success) throw new GuestRejected('Guest refused the download or destination')
    } catch (error) {
      if (error instanceof GuestRejected) throw error
      if (confirmed)
        throw new OutcomeUnknown('Check the guest destination before retrying the transfer.')
      throw new GuestRejected('Download interrupted before verification')
    } finally {
      if (!exited) await child.kill().catch(() => undefined)
    }
  }

  async download(url: URL, file: LfsObject, expect?: string) {
    this.#validate(file)
    this.guest.checkDisk(file.size)
    const response = await fetch(url, {
      redirect: 'error',
      signal: AbortSignal.timeout(300000),
      headers: { 'accept-encoding': 'identity' },
    })
    try {
      const length = response.headers.get('content-length')
      if (
        response.status !== 200 ||
        !response.body ||
        (length !== null && length !== String(file.size)) ||
        (response.headers.get('content-encoding') ?? 'identity') !== 'identity'
      )
        throw new Error('Unexpected download response')
      await this.receive(file, response.body, expect)
    } finally {
      await response.body?.cancel().catch(() => undefined)
    }
  }
}
