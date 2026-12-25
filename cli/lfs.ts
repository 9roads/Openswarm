import { createHash } from 'node:crypto'
import { createReadStream, lstatSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'
import type { MissionInfo } from '../lib/protocol.js'
import type { AttemptState, TransferStatus } from '../types/cli.js'
import type { LfsObject } from '../types/protocol.js'
import { Client, apiOrigin, RequestError } from './client.js'
import { Git } from './git.js'
import { save } from './workspace.js'

const exec = promisify(execFile)

export default class LfsClient {
  constructor(
    private api: Client,
    private git: Git,
    private info: MissionInfo
  ) {}

  // Git invokes this helper only for the configured mission endpoint. Never
  // return an API token or store a one-use credential via another helper.
  static async credential(action: string) {
    if (action !== 'get') return
    const git = new Git()
    const { slug } = git.connection()
    const target = new URL(apiOrigin)
    let raw = ''
    for await (const chunk of process.stdin) {
      raw += chunk
      if (raw.length > 8192) throw new Error('Invalid credential request')
    }
    const fields = new Map<string, string>()
    for (const line of raw.split('\n')) {
      if (!line) break
      const i = line.indexOf('=')
      if (i < 1) throw new Error('Invalid credential request')
      fields.set(line.slice(0, i), line.slice(i + 1))
    }
    const path = '/missions/' + slug
    if (
      fields.get('protocol') !== target.protocol.slice(0, -1) ||
      fields.get('host') !== target.host ||
      fields.get('path') !== 'api/v1' + path + '/info/lfs'
    )
      return
    const { token } = process.env.SWARM_LFS_UPLOAD
      ? { token: process.env.SWARM_LFS_UPLOAD }
      : await new Client().request<{ token: string }>(path + '/lfs/credentials', {
          operation: 'download',
        })
    if (!token || /[\r\n]/.test(token)) throw new Error('Invalid scoped grant')
    process.stdout.write('username=openswarm-lfs\npassword=' + token + '\n\n')
  }

  get path() {
    return '/missions/' + this.info.slug
  }

  #cached({ oid, size }: LfsObject) {
    const path = join(this.git.common, 'lfs', 'objects', oid.slice(0, 2), oid.slice(2, 4), oid)
    const stat = lstatSync(path, { throwIfNoEntry: false })
    return stat?.isFile() && stat.size === size ? path : null
  }

  async #local(object: LfsObject) {
    const { oid } = object
    const path = this.#cached(object)
    if (!path)
      throw new Error(
        'Missing local LFS bytes for ' + oid + '. Restore the file or cite a visible source.'
      )
    const hash = createHash('sha256')
    for await (const chunk of createReadStream(path)) hash.update(chunk)
    if (hash.digest('hex') !== oid) throw new Error('Corrupt local LFS object ' + oid)
  }

  async #upload(transfer: string, objects: LfsObject[], signal: AbortSignal) {
    this.git.requireLfs()
    for (const object of objects) await this.#local(object)
    const { token } = await this.api.request<{ token: string }>(this.path + '/lfs/credentials', {
      operation: 'upload',
      transfer,
    })
    const tmp = mkdtempSync(join(tmpdir(), 'swarm-lfs-'))
    try {
      // The upload sees a single manifest grant, a fresh configuration
      // and the local object cache. No push ticket or general API key.
      const upload = new Git(tmp)
      upload.run(['init', '--template=', '-q'])
      upload.configureLfs(this.info)
      upload.run(['config', '--local', 'lfs.storage', join(this.git.common, 'lfs')])
      upload.run(['config', '--local', 'lfs.activitytimeout', '120'])
      upload.run(['config', '--local', 'lfs.transfer.maxretries', '2'])
      save(join(upload.common, 'swarm-mission'), this.git.connection())
      await exec('git', ['lfs', 'push', '--object-id', 'origin', ...objects.map((o) => o.oid)], {
        cwd: tmp,
        signal,
        timeout: 15 * 60000,
        maxBuffer: 256 * 1024,
        env: {
          PATH: process.env.PATH,
          HOME: tmp,
          GIT_CONFIG_GLOBAL: '/dev/null',
          GIT_CONFIG_NOSYSTEM: '1',
          GIT_TERMINAL_PROMPT: '0',
          GIT_NO_REPLACE_OBJECTS: '1',
          SWARM_API: apiOrigin,
          SWARM_LFS_UPLOAD: token,
        },
      }).catch(() => {
        throw new Error('Git LFS transfer interrupted. Retry git swarm push with the same commit.')
      })
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
  }

  async prepare(state: AttemptState) {
    const pending = state.pending!
    const { tip, key } = pending
    const files = this.git.preflight(this.info, state, tip)
    const tree = this.git.manifest(this.info, files)
    const controls = Object.fromEntries(
      Object.entries(files).filter(([name]) => this.info.files.includes(name))
    )
    const available = tree.objects.filter((o) => this.#cached(o)).map((o) => o.oid)
    const path = this.path + '/transfers'
    let status = await this.api
      .request<TransferStatus>(path, {
        attempt: state.id,
        generation: state.generation,
        key,
        tip,
        base: state.base,
        manifest: tree.entries,
        filePolicy: this.info.filePolicy,
        files: controls,
        available,
      })
      .catch((error) => {
        if (error instanceof RequestError && error.code === 'missing_local_lfs_bytes')
          error.message =
            'Missing local LFS bytes. Restore the cache or cite a visible contribution that supplies the file.'
        throw error
      })
    if (pending.transfer && pending.transfer !== status.id)
      throw new Error('Transfer identity changed')
    pending.transfer = status.id
    save(this.git.path, state)
    const transfer = path + '/' + encodeURIComponent(status.id)
    const renew = async () =>
      this.api.request(this.path + '/attempts/' + state.id + '/renew', {
        generation: state.generation,
      })
    const controller = new AbortController()
    let renewing = false
    const timer = setInterval(() => {
      if (renewing || controller.signal.aborted) return
      renewing = true
      void renew()
        .catch(() => controller.abort())
        .finally(() => {
          renewing = false
        })
    }, 30000)
    try {
      if (status.missing.length) {
        await renew()
        const missing = tree.objects.filter((object) => status.missing.includes(object.oid))
        if (missing.length !== status.missing.length) throw new Error('Unexpected upload request')
        try {
          await this.#upload(status.id, missing, controller.signal)
        } catch (error) {
          if (error instanceof RequestError || controller.signal.aborted) throw error
          // The object may have arrived just before the connection dropped.
          status = await this.api.request<TransferStatus>(transfer)
          if (status.missing.length) throw error
        }
      }
      if (status.state === 'uploading')
        status = await this.api.request<TransferStatus>(transfer, { state: 'complete' }, 'PATCH')
      const until = Date.now() + 120000
      while (status.state === 'verifying' && Date.now() < until && !controller.signal.aborted) {
        await delay(2500, undefined, { signal: controller.signal })
        status = await this.api.request<TransferStatus>(transfer)
      }
      if (controller.signal.aborted)
        throw new Error('Could not renew the attempt. Check its status.')
      if (status.state !== 'ready')
        throw new Error('Still verifying. Retry git swarm push after reconciliation.')
      if (this.git.head !== tip) throw new Error('The local tip changed during transfer')
    } finally {
      clearInterval(timer)
    }
  }
}
