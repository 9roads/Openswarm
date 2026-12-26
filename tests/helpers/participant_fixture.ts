import type { TestContext } from '@japa/runner/core'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { digest } from '#lib/protocol'
import { attributes, researchPolicy } from '#lib/research_tree'
import MissionDisk from '#tests/helpers/mission_vm'
import { pointer, snapshot } from '#tests/helpers/research_tree'
import type { Attempt, AttemptState } from '#types/cli'
import type { GuestOptions } from '#types/guest'
import type { MissionInfo } from '#types/protocol'
import Arguments from '../../cli/arguments.js'
import { Client, RequestError } from '../../cli/client.js'
import { OutcomeUnknown } from '../../cli/guest.js'
import Participant from '../../cli/participant.js'
import Workspace, { State, type MissionWorkspace } from '../../cli/workspace.js'

// Keep real registrations, checkout locks and journals. Only the OpenSwarm
// API and VM are simulated, with separate server and local lease state.
export default class ParticipantFixture {
  readonly mission: MissionInfo = {
    slug: 'beyond-neptune',
    repo: 'test/beyond-neptune',
    instructions: 'a'.repeat(40),
    url: 'https://git.example.test/test/beyond-neptune.git',
    guest: { workspace: true, exec: true, run: true },
    filePolicy: researchPolicy,
    research: { objectives: [], resources: '', evidence: '', adaptive: false },
    scopes: ['icy-bodies'],
    files: ['swarm.json'],
    artifactPath: null,
    draft: {},
  }
  readonly lease: Attempt = {
    id: randomUUID(),
    generation: 7,
    scope: this.mission.scopes[0],
    base: 'e'.repeat(40),
    outcome: 'active',
    activity: 'develop',
    expiresAt: '2099-01-01T00:00:00Z',
  }
  readonly project: MissionWorkspace
  readonly api = new Client()
  power = 'stopped'
  onRemove?: () => void
  resumeError?: Error
  onWake?: () => void
  execute: (argv: string[], timeout: number) => Promise<number> = async () => {
    throw new Error('Unexpected guest execution')
  }
  #replies = new Map<string, { body?: object; reply: () => unknown }>()
  #readCommit?: (argv: string[], input?: GuestOptions['input']) => Buffer
  #stream?: (argv: string[]) => Promise<unknown>
  probeError?: Error
  draftError?: Error

  constructor(
    private cleanup: TestContext['cleanup'],
    screening = false,
    shared?: { workspace: MissionWorkspace; profile: string }
  ) {
    if (screening) this.mission.screening = true
    const root =
      shared?.workspace.stateRoot ?? mkdtempSync(join(realpathSync(tmpdir()), 'participant-'))
    if (!shared) cleanup(() => rmSync(root, { recursive: true, force: true }))
    const identity = { owner: shared?.workspace.record.owner ?? randomUUID(), agent: randomUUID() }
    const registry = new Workspace('https://api.example.test', identity, root, shared?.profile)
    this.project = registry.register(this.mission)
    this.project.completeJoin()
    State.save(this.project.path(this.lease.id), {
      ...this.lease,
      workspace: this.project.record.id,
      agent: identity.agent,
      ready: true,
    } satisfies AttemptState)

    this.get('', () => structuredClone(this.mission))
    this.post('/attempts/' + this.lease.id + '/resume', {}, () => {
      if (this.resumeError) throw this.resumeError
      return structuredClone(this.lease)
    })
    this.api.request = async <T>(
      path: string,
      body?: object,
      method = body ? 'POST' : 'GET',
      anonymous = false
    ) => {
      const base = '/missions/' + this.mission.slug
      if (anonymous || (path !== base && !path.startsWith(base + '/')))
        throw new Error('Unexpected mission request')
      const request = method + ' ' + path.slice(base.length)
      const handler = this.#replies.get(request)
      if (!handler) throw new Error('Unexpected request ' + request)
      // Match the JSON received by the server, omitting unset optional fields.
      if (!isDeepStrictEqual(body && JSON.parse(JSON.stringify(body)), handler.body))
        throw new Error('Unexpected request body for ' + request)
      return (await handler.reply()) as T
    }
  }

  sibling(profile: string) {
    return new ParticipantFixture(this.cleanup, Boolean(this.mission.screening), {
      workspace: this.project,
      profile,
    })
  }

  get(route: string, reply: () => unknown) {
    this.#replies.set('GET ' + route, { reply })
  }

  post(route: string, body: object, reply: () => unknown) {
    this.#replies.set('POST ' + route, { body, reply })
  }

  patch(route: string, body: object, reply: () => unknown) {
    this.#replies.set('PATCH ' + route, { body, reply })
  }

  get state() {
    return this.project.state(this.lease.id)
  }

  save(changes: Partial<AttemptState>) {
    State.save(this.project.path(this.lease.id), { ...this.state, ...changes })
  }

  journal(changes: Partial<NonNullable<AttemptState['pending']>> = {}) {
    const { id: attempt, base, generation } = this.state
    const pending = {
      attempt,
      base,
      generation,
      key: randomUUID(),
      tip: 'd'.repeat(40),
      complete: false,
      ...changes,
    }
    this.save({ pending })
    return pending
  }

  // The host journaled the request, but the coordinator has no screening or
  // Git ref yet. A receipt can appear while settlement takes the mission lock.
  interruptedPublication() {
    const id = randomUUID()
    const pending = this.journal({
      requesting: true,
      ...(this.mission.screening ? { transfer: id } : { id }),
    })
    const oid = pending.tip
    const respond = (reply: () => unknown) => {
      if (this.mission.screening) this.get('/pushes/' + id, reply)
      else this.post('/pushes/' + id + '/confirm', {}, reply)
    }
    respond(() => {
      if (this.mission.screening) throw new RequestError(404, 'unknown_push')
      return { id, oid, state: 'requested', retry: 'push_same_tip' }
    })
    return { id, oid, pending, respond }
  }

  async freshDecision() {
    rmSync(this.project.path(this.lease.id))
    this.lease.base = null
    const key = randomUUID()
    const intent = 'Measure field brightness'
    const exploration = { probability: null, sample: 0 }
    this.get('/explore?offset=0', () => ({ research: { exploration } }))
    await this.dispatch('decide', '--key', key)
    this.post(
      '/attempts',
      {
        base: null,
        intent,
        key,
        activity: 'develop',
        decision: { ...exploration, draw: null },
      },
      () => this.lease
    )
    const draft: { oid?: string | null; files: Record<string, string> } = { files: {} }
    this.#readCommit = (argv, input) => {
      if (argv[4] === 'probe') return Buffer.from('pending')
      if (argv[4] !== 'snapshot' || typeof input !== 'string')
        throw new Error('Unexpected guest operation')
      Object.assign(draft, JSON.parse(input))
      return Buffer.from('ready')
    }
    return { args: ['start', 'fresh', '--key', key, '--intent', intent], draft }
  }

  // The simulated guest serves a clean snapshot. The participant still
  // reads and verifies the commit, trees, blobs and pointer.
  commitSlice(size: number) {
    const { id: attempt, base, generation, scope } = this.lease
    const files = {
      'swarm.json': JSON.stringify({
        v: 1,
        scope,
        kind: 'failure',
        links: [],
        summary: 'No detections.',
      }),
    }
    const slice = pointer(size)
    const tree = snapshot({ 'data/field.fits': slice, ...files })
    const objects = new Map<string, { header: Buffer; bytes: Buffer }>()
    const add = (kind: string, bytes: Buffer) => {
      const description = kind + ' ' + bytes.length
      const oid = createHash('sha1')
        .update(description + '\0')
        .update(bytes)
        .digest('hex')
      objects.set(oid, { header: Buffer.from(oid + ' ' + description + '\n'), bytes })
      return oid
    }
    const entry = (name: string, oid: string, mode = '100644') =>
      Buffer.concat([Buffer.from(mode + ' ' + name + '\0'), Buffer.from(oid, 'hex')])
    const data = add('tree', entry('field.fits', add('blob', Buffer.from(slice))))
    const root = add(
      'tree',
      Buffer.concat([
        entry('.gitattributes', add('blob', Buffer.from(attributes))),
        entry('data', data, '40000'),
        entry('swarm.json', add('blob', Buffer.from(files['swarm.json']))),
      ])
    )
    const author = 'Tester <test@example.net> 1700000000 +0000'
    const parent = base === null ? '' : `parent ${base}\n`
    const commit = `tree ${root}\n${parent}author ${author}\ncommitter ${author}\n\nTest\n`
    const tip = add('commit', Buffer.from(commit))
    const [object] = tree.objects
    this.mission.lfsWrites = true
    if (base !== null) this.get('/reviews?sources[]=' + base, () => ({ items: [] }))
    this.#readCommit = (argv, input) => {
      if (argv[4] === 'draft') {
        if (this.draftError) throw this.draftError
        return Buffer.from('ready')
      }
      if (argv.includes('rev-parse')) return Buffer.from(tip + '\n')
      if (argv.includes('status') || argv[0] === '/usr/bin/git-lfs') return Buffer.alloc(0)
      if (argv[4] === 'probe' && argv[7] === object.oid) {
        if (this.probeError) throw this.probeError
        return Buffer.from(JSON.stringify(object))
      }
      if (!argv.includes('cat-file') || typeof input !== 'string')
        throw new Error('Unexpected guest operation')
      return Buffer.concat(
        input
          .trim()
          .split('\n')
          .flatMap((id) => {
            const { header, bytes } = objects.get(id)!
            return argv.includes('--batch-check') ? [header] : [header, bytes, Buffer.from('\n')]
          })
      )
    }
    return {
      attempt,
      base,
      generation,
      tip,
      key: randomUUID(),
      filePolicy: researchPolicy,
      files,
      manifest: tree.entries,
      available: [object.oid],
    }
  }

  // The coordinator accepted the pack but the guest lost the Git response.
  // A direct push must then recover the receipt through confirmation.
  losePushReply(tip: string, send: () => Promise<void>) {
    this.#stream = async (argv) => {
      if (argv[4] !== 'push' || argv[5] !== tip) throw new Error('Unexpected Git send')
      await send()
      throw new Error('Lost Git response')
    }
  }

  // The host received the final PUT response. Simulate the SDK installing a
  // verified pointer, optionally losing the exit event after the commit byte.
  uploadedArtifact(loseExit = false) {
    const id = randomUUID()
    const input = { oid: digest('sample'), size: 6 }
    const storage = { origin: 'https://storage.googleapis.com', bucket: 'bucket' }
    const name = 'evidence.json'
    const { project, mission, lease } = this
    mission.artifactPath = name
    mission.files = ['swarm.json', name]
    mission.storage = storage
    project.record.policy = Workspace.policy(mission)
    State.save(join(project.directory, 'registration'), project.record)
    const url =
      storage.origin +
      '/upload/storage/v1/b/bucket/o?uploadType=resumable&upload_id=abc&name=staging%2F' +
      mission.slug +
      '%2F' +
      id
    const journal = join(
      project.directory,
      'upload-' + digest(project.path(lease.id) + ':' + input.oid)
    )
    State.save(journal, { id, url, uploaded: true })
    const record = {
      v: 1,
      artifact: id,
      sha256: input.oid,
      size: input.size,
      mediaType: 'application/octet-stream',
    }
    const disk: { pointer?: Buffer } = {}
    this.#readCommit = (argv) => {
      if (argv[4] !== 'probe') throw new Error('Unexpected artifact command')
      const installed = disk.pointer
      if (argv[7] === name)
        return Buffer.from(
          JSON.stringify(installed ? { oid: digest(installed), size: installed.length } : null)
        )
      if (argv[7] !== 'scratch/sample') throw new Error('Unexpected artifact path')
      return Buffer.from(JSON.stringify(input))
    }
    this.#stream = async (argv) => {
      if (argv[4] !== 'receive' || argv[7] !== name) throw new Error('Unexpected artifact transfer')
      const chunks: Buffer[] = []
      return {
        takeStdin: async () => ({
          async write(data: Uint8Array | string) {
            if (data === '!') disk.pointer = Buffer.concat(chunks)
            else chunks.push(Buffer.from(data))
          },
          async close() {},
        }),
        async wait() {
          if (loseExit) throw new Error('Lost exit event')
          return { success: Boolean(disk.pointer) }
        },
        async kill() {},
      }
    }
    const complete = '/artifacts/' + id + '/complete'
    this.post(complete, {}, () => record)
    return {
      pointer: record,
      journal,
      complete,
      installed: () => disk.pointer && JSON.parse(disk.pointer.toString('utf8')),
    }
  }

  async loseExecutionResult(assert: TestContext['assert']) {
    this.execute = async () => {
      throw new OutcomeUnknown()
    }
    await assert.rejects(() => this.dispatch('exec', '--', 'git', 'status'), OutcomeUnknown)
    const operation = this.project.operation
    if (!operation) throw new Error('Missing unresolved operation')
    return operation
  }

  async dispatch(...args: string[]) {
    const input = Arguments.parse(args)
    const participant = new Participant(
      this.api,
      this.project,
      structuredClone(this.mission),
      input
    )
    Object.assign(participant.vm, {
      status: async () => ({ status: this.power }),
      remove: async (id: string) => {
        if (!this.onRemove) throw new Error('Unexpected VM removal')
        this.onRemove()
        return { removed: id }
      },
      open: async () => {
        this.power = 'running'
        this.onWake?.()
        return (id: string) => ({
          repo: '/work/repo',
          root: '/work/attempts/' + id,
          home: '/work/homes/' + id,
          stream: this.#stream,
          timeoutMs: 120000,
          runtime: { image: 'pinned', cpus: 2, memoryMiB: 4096, diskGiB: 20 },
          run: async (argv: string[], options?: GuestOptions) => {
            if (id !== this.lease.id) throw new Error('Unexpected guest workspace')
            if (argv.includes('check')) return Buffer.from('ready')
            if (argv.includes('ls'))
              return Buffer.from('{"path":".","entries":[],"truncated":false}')
            if (!this.#readCommit) throw new Error('Unexpected guest operation')
            return this.#readCommit(argv, options?.input)
          },
          execute: this.execute,
        })
      },
    })
    return participant.dispatch()
  }
}

export function pausedDisk(cleanup: TestContext['cleanup']) {
  const { api, mission, lease } = new ParticipantFixture(cleanup)
  const disk = new MissionDisk(cleanup, mission)
  const { workspace } = disk
  State.save(workspace.path(lease.id), {
    ...lease,
    workspace: workspace.record.id,
    agent: workspace.agent,
    ready: true,
  })
  mission.guest = { workspace: false, exec: false, run: false }
  const dispatch = (...args: string[]) => {
    const command = new Participant(api, workspace, mission, Arguments.parse(args))
    Object.assign(command, { vm: disk.mission })
    return command.dispatch()
  }
  return { disk, dispatch, lease }
}
