import { existsSync, unlinkSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { digest, limits, type MissionInfo, type ArtifactPointer } from '../lib/protocol.js'
import { type Client, RequestError } from './client.js'
import type { LfsObject } from '../types/protocol.js'
import type { Session, AttemptState } from '../types/cli.js'
import type { Git } from './git.js'
import { State, uuid } from './workspace.js'
import { GuestTransfer, StorageTarget } from './transfer.js'

export class ArtifactClient {
  constructor(
    private api: Client,
    private path: string,
    private git: Git,
    private info: MissionInfo,
    private mutate: (action: () => Promise<void>) => Promise<void>
  ) {}

  get target() {
    const name = this.info.artifactPath
    if (
      !name ||
      name === 'swarm.json' ||
      !/^[a-z]+\.json$/.test(name) ||
      !this.info.files.includes(name)
    )
      throw new Error('This mission does not accept artifacts')
    return new GuestTransfer(this.git.guest, name, 'record')
  }

  #acknowledged(response: Response, max: number) {
    const range = response.headers.get('range')
    if (response.status !== 308 || response.headers.has('location'))
      throw new Error('Unexpected storage response')
    if (!range) return 0
    const end = /^bytes=0-([0-9]+)$/.exec(range)
    const offset = Number(end?.[1]) + 1
    if (!Number.isSafeInteger(offset) || offset > max) throw new Error('Invalid upload offset')
    return offset
  }

  async #stage(source: GuestTransfer, file: LfsObject, state: string, storage: StorageTarget) {
    const { oid: sha256, size } = file
    // Saving the key before requesting the session also covers loss of the
    // first HTTP response. Only the API may choose an object ID or upload URL.
    const saved = existsSync(state) ? State.read<Session | { key: string }>(state) : undefined
    const resume = Boolean(saved && 'url' in saved)
    let session: Session
    if (saved && 'url' in saved) session = saved
    else {
      const key = saved?.key ?? randomUUID()
      if (!uuid.test(key)) throw new Error('Invalid artifact reservation key')
      if (!saved) State.save(state, { key })
      const { id, url } = await this.api
        .request<Session>(this.path + '/artifacts', {
          key,
          sha256,
          size,
          mediaType: 'application/octet-stream',
        })
        .catch((error) => {
          // A lost initial response may outlive collection. Only an explicit
          // closure allows a new key, and only on a fresh user invocation.
          if (
            error instanceof RequestError &&
            error.status === 409 &&
            error.code === 'reservation_closed'
          )
            unlinkSync(state)
          throw error
        })
      session = { id, url }
    }
    const url = storage.session(session.url, session.id)
    if (!resume) State.save(state, session)
    if (session.uploaded) return session.id
    // The local emulator closes an upload on a status probe. Keep its last
    // acknowledged offset. Production GCS can also recover a lost response.
    let offset = session.offset ?? 0
    if (resume && url.protocol === 'https:') {
      const check = await fetch(url, {
        method: 'PUT',
        redirect: 'manual',
        signal: AbortSignal.timeout(30000),
        headers: { 'Content-Range': 'bytes */' + size, 'Content-Length': '0' },
      })
      await check.body?.cancel()
      if (check.ok || check.status === 404 || check.status === 410) offset = size
      else offset = this.#acknowledged(check, size)
    }
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > size)
      throw new Error('Invalid upload offset')
    if (offset === size) return session.id
    let end = 0
    for await (const chunk of source.chunks(file)) {
      const start = end
      end += chunk.length
      if (offset >= end) continue
      const response = await fetch(url, {
        method: 'PUT',
        redirect: 'manual',
        headers: {
          'Content-Type': 'application/octet-stream',
          'Content-Length': String(end - offset),
          'Content-Range': 'bytes ' + offset + '-' + (end - 1) + '/' + size,
        },
        body: chunk.subarray(offset - start),
        signal: AbortSignal.timeout(120000),
      })
      await response.body?.cancel()
      if ((end === size && response.ok) || response.status === 404 || response.status === 410) {
        // A completed session can disappear. Confirm via the authenticated API.
        break
      }
      const next = this.#acknowledged(response, end)
      if (next <= offset) throw new Error('Interrupted upload. Run artifact add again to resume.')
      offset = next
      State.save(state, { ...session, offset })
      if (offset < end) throw new Error('Interrupted upload. Run artifact add again to resume.')
    }
    State.save(state, { ...session, uploaded: true })
    return session.id
  }

  async #upload(source: GuestTransfer, file: LfsObject) {
    // Scope resumable session secrets to the host attempt. Leave the session
    // usable until its verified pointer has actually been installed.
    const state = join(this.git.common, 'upload-' + digest(this.git.path + ':' + file.oid))
    const id = await this.#stage(source, file, state, new StorageTarget(this.info))
    const pointer = await this.api
      .request<ArtifactPointer | { id: string; state: string }>(
        this.path + '/artifacts/' + id + '/complete',
        {}
      )
      .catch((error) => {
        // A proxy failure or a concurrent verification does not invalidate
        // the uploaded object. Keep its ID so a retry cannot charge twice.
        if (
          error instanceof RequestError &&
          ((error.status === 404 && error.code === 'unknown_artifact') ||
            (error.status === 413 && error.code === 'artifact_overflow') ||
            (error.status === 422 &&
              [
                'verification_failed',
                'generation_changed',
                'missing_generation',
                'artifact_overflow',
                'wrong_artifact_size',
                'digest_mismatch',
              ].includes(error.code)))
        )
          unlinkSync(state)
        throw error
      })
    if ('state' in pointer)
      throw new Error(
        'Artifact ' + id + ' is verifying. Run this command again after reconciliation.'
      )
    if (
      pointer.v !== 1 ||
      pointer.artifact !== id ||
      pointer.sha256 !== file.oid ||
      pointer.size !== file.size ||
      pointer.mediaType !== 'application/octet-stream'
    )
      throw new Error('Verification did not complete')
    // Copy only the expected public fields. A storage URL is never pointer data.
    const record = {
      v: 1 as const,
      artifact: id,
      sha256: file.oid,
      size: file.size,
      mediaType: pointer.mediaType,
    }
    const content = Buffer.from(JSON.stringify(record) + '\n')
    return { record, state, content, object: { oid: digest(content), size: content.length } }
  }

  async add(file: string) {
    const target = this.target
    if (await target.probe()) throw new Error('Move the existing pointer first')
    const source = new GuestTransfer(this.git.guest, file)
    const input = await source.probe()
    if (!input) throw new Error('Missing guest artifact file')
    const result = await this.#upload(source, input)
    // The host can resume an interrupted upload using its session alone.
    // Start the guest operation journal only when modifying the draft.
    await this.mutate(() => target.receive(result.object, [result.content]))
    unlinkSync(result.state)
    return result.record
  }

  async get(id: string, file: string) {
    if (!this.info.artifactPath || !uuid.test(id) || !file.startsWith('scratch/'))
      throw new Error('Select an artifact ID and a new destination under scratch/')
    const storage = new StorageTarget(this.info)
    const target = new GuestTransfer(this.git.guest, file)
    if (await target.probe()) throw new Error('Destination exists')
    const info = await this.api.request<ArtifactPointer & { url: string }>(
      this.path + '/artifacts/' + id
    )
    if (info.v !== 1 || info.artifact !== id) throw new Error('Artifact identity changed')
    await this.mutate(() =>
      target.download(storage.download(info.url, id), { oid: info.sha256, size: info.size })
    )
    return { path: file, sha256: info.sha256, size: info.size }
  }

  async externalize(state: AttemptState, tip: string) {
    const target = this.target
    const name = this.info.artifactPath!
    const parents = await this.git.run(['rev-list', '--parents', '-1', tip])
    const entry = await this.git.run(['ls-tree', tip, '--', name])
    const expected = /^100644 blob ([0-9a-f]{40})\t([a-z]+\.json)\n$/.exec(entry)
    if (!expected || expected[2] !== name) throw new Error('Missing committed artifact file')
    // skip-worktree and assume-unchanged can hide a dirty file from status.
    // Check the bytes against the original blob before authorizing an upload.
    const input = await target.probe(expected[1])
    if (
      !input ||
      input.size <= limits.blob ||
      state.pending ||
      parents.trim() !== (state.base === null ? tip : tip + ' ' + state.base) ||
      (await this.git.run(['status', '--porcelain'])) ||
      (await this.git.head()) !== tip
    )
      throw new Error('Expected a clean single commit containing oversized ' + name)
    const result = await this.#upload(target, input)
    const current = await target.probe()
    if (current?.oid !== input.oid || (await this.git.head()) !== tip)
      throw new Error('Artifact or commit changed during upload')
    await this.mutate(async () => {
      const content = result.content.toString('utf8')
      const blob = await this.git.run(['hash-object', '-w', '--stdin'], { input: content })
      const index = this.git.guest.home + '/swarm-index-' + randomUUID()
      const env = { GIT_INDEX_FILE: index }
      try {
        await this.git.run(['read-tree', tip], { env })
        await this.git.run(['update-index', '--cacheinfo', '100644', blob.trim(), name], { env })
        const written = await this.git.run(['write-tree'], { env })
        const tree = written.trim()
        const { original } = await this.git.squash(state, tip, tree)
        process.stderr.write('Original commit saved at ' + original + '\n')
        await this.git.run(['read-tree', tree])
        await target.receive(result.object, [result.content], input.oid)
        unlinkSync(result.state)
      } finally {
        // A best-effort cleanup must not mask a lost reply from the rewrite.
        await this.git.guest.run(['/bin/rm', '-f', '--', index]).catch(() => undefined)
      }
    })
  }
}
