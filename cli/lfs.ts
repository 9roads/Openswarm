import { setTimeout as delay } from 'node:timers/promises'
import { isDeepStrictEqual } from 'node:util'
import type { MissionInfo } from '../lib/protocol.js'
import ResearchTree, { researchLimits } from '../lib/research_tree.js'
import type { AttemptState, TransferStatus } from '../types/cli.js'
import type { LfsObject } from '../types/protocol.js'
import type { StorageAction } from '../types/lfs.js'
import { Client, RequestError } from './client.js'
import type { Git } from './git.js'
import { GuestTransfer, StorageTarget } from './transfer.js'
import { State, uuid } from './workspace.js'

export default class LfsClient {
  constructor(
    private api: Client,
    private git: Git,
    private info: MissionInfo
  ) {}

  get path() {
    return '/missions/' + this.info.slug
  }

  // Fetch a single short-lived action immediately before streaming that object.
  // Never send the account credential to the batch endpoint or storage.
  async #action(object: LfsObject, transfer?: string) {
    const operation = transfer ? 'upload' : 'download'
    const { token } = await this.api.request<{ token: string }>(this.path + '/lfs/credentials', {
      operation,
      transfer,
    })
    if (typeof token !== 'string' || !token || token.length > 3000 || /[\r\n]/.test(token))
      throw new Error('Invalid scoped grant')
    const media = 'application/vnd.git-lfs+json'
    const response = await fetch(
      Client.origin + '/api/v1' + this.path + '/info/lfs/objects/batch',
      {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(60000),
        headers: {
          'accept': media,
          'content-type': media,
          'authorization': 'Basic ' + Buffer.from('openswarm-lfs:' + token).toString('base64'),
        },
        body: JSON.stringify({
          operation,
          transfers: ['basic'],
          hash_algo: 'sha256',
          objects: [object],
        }),
      }
    )
    if (
      !response.ok ||
      !response.body ||
      response.headers.get('content-type')?.split(';')[0] !== media
    ) {
      await response.body?.cancel()
      throw new Error('LFS batch request refused')
    }
    const chunks: Uint8Array[] = []
    let size = 0
    for await (const chunk of response.body) {
      size += chunk.length
      if (size > 32768) throw new Error('Oversized LFS batch response')
      chunks.push(chunk)
    }
    const result = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    const item = result?.objects?.[0]
    if (
      result?.transfer !== 'basic' ||
      result.hash_algo !== 'sha256' ||
      !Array.isArray(result.objects) ||
      result.objects.length !== 1 ||
      item?.oid !== object.oid ||
      item.size !== object.size ||
      item.error
    )
      throw new Error('LFS object unavailable')
    // A previous create-only upload may already have arrived.
    if (transfer && item.actions === undefined) return
    const action = item.actions?.[operation] as StorageAction | undefined
    if (
      !item.authenticated ||
      !action ||
      !Number.isSafeInteger(action.expires_in) ||
      action.expires_in < 1 ||
      action.expires_in > 300
    )
      throw new Error('Invalid LFS action')
    return action
  }

  async #local(object: LfsObject) {
    const source = new GuestTransfer(this.git.guest, object.oid, 'lfs')
    if (isDeepStrictEqual(await source.probe(), object)) return source
  }

  async #upload(transfer: string, object: LfsObject, source: GuestTransfer) {
    const storage = new StorageTarget(this.info)
    const action = await this.#action(object, transfer)
    if (!action) return
    const headers = {
      'x-goog-content-length-range': object.size + ',' + object.size,
      'x-goog-if-generation-match': '0',
    }
    if (!isDeepStrictEqual(action.header, headers)) throw new Error('Invalid LFS upload headers')
    const request: RequestInit & { duplex: 'half' } = {
      method: 'PUT',
      duplex: 'half',
      redirect: 'error',
      signal: AbortSignal.timeout(300000),
      headers: { ...headers, 'content-length': String(object.size) },
      body: source.chunks(object),
    }
    const result = await fetch(storage.upload(action.href), request)
    await result.body?.cancel()
    if (!result.ok)
      throw new Error('LFS upload interrupted. Retry openswarm push with the same commit.')
  }

  async pull(paths: string[]) {
    if (
      !ResearchTree.accepts(this.info.filePolicy) ||
      !paths.length ||
      paths.length > researchLimits.files ||
      paths.some((path) => !path.startsWith('data/')) ||
      new Set(paths).size !== paths.length
    )
      throw new Error('Select specific data/ files for openswarm lfs pull')
    const storage = new StorageTarget(this.info)
    const tip = await this.git.head()
    if (this.git.root.startsWith('/work/fetches/') && this.git.root !== '/work/fetches/' + tip)
      throw new Error('The review checkout changed')
    const contents = await this.git.files(this.info, tip)
    const tree = this.git.manifest(this.info, contents)
    const selected = paths.map((path) => {
      const entry = tree.entries.find((item) => item.path === path)
      if (!entry?.lfs) throw new Error('Expected a committed LFS pointer at each selected path')
      return { path, object: entry.lfs, pointer: entry.sha256, blob: entry.blob }
    })
    const files = []
    for (const { path, object, pointer, blob } of selected) {
      const target = new GuestTransfer(this.git.guest, path)
      const current = await target.probe()
      if (!isDeepStrictEqual(current, object)) {
        if (current?.oid !== pointer) throw new Error('Refusing to overwrite a changed data file')
        const action = await this.#action(object)
        if (!action || action.header) throw new Error('Invalid LFS download headers')
        // A previous status can cache the small pointer's size, causing Git
        // to report a verified download as dirty without running LFS clean.
        // Invalidate only this stat entry under the workspace lock, keeping
        // the exact mode and object. Never replace a staged edit or conflict.
        const index = await this.git.run(['ls-files', '--stage', '--', path])
        if (index !== '100644 ' + blob + ' 0\t' + path + '\n')
          throw new Error('Refusing to overwrite a staged data file')
        await this.git.run(['update-index', '--cacheinfo', '100644', blob, path])
        await target.download(storage.download(action.href), object, pointer)
      }
      files.push({ path, sha256: object.oid, size: object.size })
    }
    return { files }
  }

  // A response may be lost before the host knows the reservation ID. Replay
  // only the journaled request. This path does not need a running guest.
  static async recover(api: Client, info: MissionInfo, state: AttemptState, statePath: string) {
    const pending = state.pending
    const input = pending?.reservation
    if (
      !pending ||
      !input ||
      pending.transfer ||
      input.key !== pending.key ||
      input.tip !== pending.tip ||
      input.attempt !== state.id ||
      input.generation !== state.generation ||
      input.base !== state.base ||
      !ResearchTree.accepts(input.filePolicy) ||
      !isDeepStrictEqual(input.filePolicy, info.filePolicy) ||
      !new ResearchTree(input.manifest).valid(info.files, input.files)
    )
      throw new Error('Transfer reservation changed. Inspect the original attempt.')
    const status = await api
      .request<TransferStatus>('/missions/' + info.slug + '/transfers', input)
      .catch((error) => {
        if (error instanceof RequestError && error.code === 'missing_local_lfs_bytes')
          error.message =
            'Missing local LFS bytes. Restore the cache or cite a visible contribution that supplies the file.'
        throw error
      })
    if (!uuid.test(status.id)) throw new Error('Invalid transfer ID')
    pending.transfer = status.id
    delete pending.reservation
    State.save(statePath, state)
    return status
  }

  async prepare(state: AttemptState, files: Record<string, string>) {
    const pending = state.pending
    const filePolicy = this.info.filePolicy
    if (!pending || !filePolicy || !ResearchTree.accepts(filePolicy))
      throw new Error('Missing research snapshot')
    const { tip, key } = pending
    const tree = this.git.manifest(this.info, files)
    // Hash each candidate once per command, even for the first upload.
    // A resumed command must verify the live guest files again.
    const local = new Map<string, GuestTransfer>()
    if (!pending.transfer && !pending.reservation) {
      for (const object of tree.objects) {
        const source = await this.#local(object)
        if (source) local.set(object.oid, source)
      }
      pending.reservation = {
        attempt: state.id,
        generation: state.generation,
        key,
        tip,
        base: state.base,
        manifest: tree.entries,
        filePolicy,
        available: [...local.keys()],
        files: Object.fromEntries(
          Object.entries(files).filter(([name]) => this.info.files.includes(name))
        ),
      }
      State.save(this.git.path, state)
    }
    const path = this.path + '/transfers/'
    let status = pending.transfer
      ? await this.api.request<TransferStatus>(path + encodeURIComponent(pending.transfer))
      : await LfsClient.recover(this.api, this.info, state, this.git.path)
    if (status.id !== pending.transfer || !uuid.test(status.id))
      throw new Error('Transfer identity changed')
    const transfer = path + status.id
    if (status.missing.length) {
      const missing = tree.objects.filter((object) => status.missing.includes(object.oid))
      if (missing.length !== status.missing.length) throw new Error('Unexpected upload request')
      for (const object of missing) {
        if (!status.missing.includes(object.oid)) continue
        const source = local.get(object.oid) ?? (await this.#local(object))
        if (!source) throw new Error('Missing or corrupt LFS object ' + object.oid)
        try {
          await this.#upload(status.id, object, source)
        } catch (error) {
          if (error instanceof RequestError) throw error
          // A sibling may have won this create-only PUT, or storage may
          // have completed it before the response was lost. Reconcile this
          // object before sending any remaining bytes for the same transfer.
          status = await this.api.request<TransferStatus>(transfer)
          if (
            status.id !== pending.transfer ||
            status.missing.includes(object.oid) ||
            status.missing.some((oid) => !missing.some((item) => item.oid === oid))
          )
            throw error
        }
      }
    }
    if (status.state === 'uploading')
      status = await this.api.request<TransferStatus>(transfer, { state: 'complete' }, 'PATCH')
    const until = Date.now() + 120000
    while (status.state === 'verifying' && Date.now() < until) {
      await delay(2500)
      status = await this.api.request<TransferStatus>(transfer)
    }
    if (status.state !== 'ready' || status.id !== pending.transfer || status.missing.length)
      throw new Error('Still verifying. Retry openswarm push after reconciliation.')
    if ((await this.git.head()) !== tip) throw new Error('The guest tip changed during transfer')
  }
}
