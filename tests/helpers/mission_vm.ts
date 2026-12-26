import type { TestContext } from '@japa/runner/core'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  ExecOptionsBuilder,
  NetworkPolicy,
  SandboxNotFoundError,
  SandboxStopTimedOutError,
  type Sandbox,
  type Sandboxes,
} from 'microsandbox'
import { digest } from '#lib/protocol'
import type { VmRecord } from '#types/cli'
import type { MissionInfo } from '#types/protocol'
import ResearchRuntime from '../../cli/runtime.js'
import MissionVm from '../../cli/sandbox.js'
import { imageEnvironment, imageRuntime } from '../../cli/native.js'
import Workspace, { State, MissionWorkspace } from '../../cli/workspace.js'

// A participant at the terminal only confirms removal of the expected disk.
export class ConfirmedRemoval extends MissionVm {
  onPrompt?: () => void

  protected override async confirm(id: string, description: string) {
    if (
      id !== State.read<VmRecord>(this.workspace.vm).id ||
      !description.startsWith('Permanently remove ' + this.workspace.record.name + ' ')
    )
      throw new Error('Unexpected confirmation prompt')
    this.onPrompt?.()
  }
}

// An in-memory Microsandbox backend. The only persisted files are the real
// OpenSwarm registration, lock and VM records under this test's private root.
export default class MissionDisk extends ResearchRuntime {
  readonly root: string
  readonly name = 'os-' + digest(randomUUID()).slice(0, 24)
  readonly workspace: MissionWorkspace
  readonly mission: MissionVm
  id = 'local:1'
  power = 'missing'
  context = 'local'
  redacted: string[] = []
  updated = Date.now()
  otherRunning = false
  hostAvailable = true
  installed = false
  guestCpus = 2
  timeout?: 'draining' | 'restarted' | 'replaced' | 'unresolved'
  loseResizeReply = false
  loseDestroyReply = false
  listed?: { id: string; name: string }
  draft?: { attempt: string; text: string }
  spec!: ReturnType<MissionDisk['builder']>['spec']

  constructor(cleanup: TestContext['cleanup'], info?: MissionInfo, installation?: MissionDisk) {
    super()
    this.root = installation?.root ?? mkdtempSync(join(realpathSync(tmpdir()), 'mission-vm-'))
    if (!installation) cleanup(() => rmSync(this.root, { recursive: true, force: true }))
    const api = 'https://test.example'
    const owner = installation?.workspace.record.owner ?? randomUUID()
    const slug = info?.slug ?? 'neptune'
    this.workspace = new MissionWorkspace(
      {
        id: Workspace.id(api, owner, slug),
        api,
        owner,
        slug,
        url: info?.url ?? api + '/neptune.git',
        name: this.name,
        policy: info ? Workspace.policy(info) : 'b'.repeat(64),
        joined: false,
      },
      randomUUID(),
      this.root
    )
    State.privateDirectory(this.workspace.directory)
    this.register()
    this.mission = new MissionVm(this.workspace, this)
  }

  register(name = this.name) {
    State.save(join(this.workspace.directory, 'registration'), { ...this.workspace.record, name })
  }

  get state() {
    return State.read<VmRecord>(this.workspace.vm)
  }

  async join() {
    const guest = await this.mission.open('join')
    this.workspace.record.joined = true
    this.register()
    return guest()
  }

  finish(seconds: number, status = 'stopped') {
    this.updated += seconds * 1000
    this.power = status
  }

  get image() {
    return 'docker.io/library/python@sha256:' + 'c'.repeat(64)
  }

  checkHost() {
    if (!this.hostAvailable) throw new Error('Insufficient capacity')
    return { availableMemoryMiB: 8192, availableDiskMiB: 40960 }
  }

  async provision() {
    if (this.installed) throw new Error('Refusing to overwrite an existing disk')
    this.installed = true
    return this.verify()
  }

  async verify() {
    if (!this.installed) throw new Error('Missing guest tools')
    return { python: '3.13', uv: '0.12', git: '2.47', lfs: '3.6', rg: '14' }
  }

  async ready() {
    const disk = this
    const vm = {
      contextKind: this.context,
      name: this.name,
      get id() {
        return disk.id
      },
      status: async () => this.power,
      info: async () => ({
        id: this.id,
        status: this.power,
        updatedAt: new Date(this.updated).toISOString(),
      }),
      config: async () => ({
        kind: 'local',
        name: this.name,
        spec: this.spec,
        unavailable: [],
        redacted: this.redacted,
      }),
      metrics: async () => ({ uptimeMs: 1000 }),
      storageUsage: async () => ({ allocatedBytes: 512 }),
      execWith: async () => ({
        success: this.power === 'running',
        stdout: () =>
          JSON.stringify([
            1000,
            1000,
            this.guestCpus,
            this.spec.resources.memoryMib * 1024,
            20 * 1024 ** 3,
          ]),
      }),
      execStreamWith: async (
        program: string,
        configure: Parameters<Sandbox['execStreamWith']>[1]
      ) => {
        if (!this.draft) throw new Error('Disconnected before guest dispatch')
        const options = configure(new ExecOptionsBuilder())
        if (!('build' in options) || typeof options.build !== 'function')
          throw new Error('Missing SDK execution options')
        const { args, stdin } = options.build()
        if (program !== '/usr/bin/env' || args.at(-4) !== 'inspect')
          throw new Error('Expected a worktree inspection')
        const { attempt, text } = this.draft
        const { attempts } = JSON.parse(Buffer.from(stdin.data).toString())
        if (attempts[attempt]?.draft?.hashes['swarm.json'] !== digest(text))
          return [
            { kind: 'stderr', data: Buffer.from('Unpublished work in ' + attempt) },
            { kind: 'exited', code: 1 },
          ]
        return [
          { kind: 'stdout', data: Buffer.from('ready') },
          { kind: 'exited', code: 0 },
        ]
      },
      stopWithTimeout: async () => {
        if (!this.timeout) return this.finish(1)
        if (this.timeout === 'replaced') this.id = 'local:2'
        this.finish(1, this.timeout === 'restarted' ? 'running' : 'draining')
        throw new SandboxStopTimedOutError('Graceful shutdown timed out')
      },
      killWithTimeout: async () => {
        if (this.timeout === 'unresolved') return
        this.finish(1)
      },
      destroy: async () => {
        if (this.power !== 'stopped') throw new Error('VM still running')
        this.power = 'missing'
        if (this.loseDestroyReply) throw new Error('Disconnected after removing the disk')
      },
      modify: async ({ dryRun, memory }: { dryRun?: boolean; memory: number }) => {
        if (dryRun) return { conflicts: [], changes: [] }
        this.spec.resources.memoryMib = this.spec.resources.maxMemoryMib = memory
        if (this.loseResizeReply) throw new Error('Disconnected after applying the resize')
        return { applied: true }
      },
    }
    const start = () => {
      this.finish(1, 'running')
      return vm
    }
    return {
      context: { kind: this.context },
      list: async () => ({
        sandboxes: [
          ...(this.power !== 'missing' ? [vm] : []),
          ...(this.otherRunning ? [{ name: 'other', status: async () => 'running' }] : []),
          ...(this.listed ? [this.listed] : []),
        ],
      }),
      get: async (name: string) => {
        if (name !== this.name || this.power === 'missing') throw new SandboxNotFoundError(name)
        return vm
      },
      builder: (name: string) => this.builder(name, start),
      startDetached: start,
    } as unknown as Sandboxes
  }

  // Capture the actual builder values. The SDK's saved form renames its
  // default network connection limit and normalizes deployment profile names.
  private builder(name: string, start: () => object) {
    const spec = {
      image: { reference: '', sizeMib: 0 },
      resources: { cpus: 0, maxCpus: 0, memoryMib: 0, maxMemoryMib: 0, nestedVirt: true },
      network: {
        enabled: false,
        dns: { rebindProtection: false },
        policy: NetworkPolicy.none(),
        maxConnections: null,
      },
      lifecycle: { ephemeral: true, idleTimeoutSecs: 0, maxDurationSecs: 0 },
      runtime: { ...structuredClone(imageRuntime), user: '' },
      env: structuredClone(imageEnvironment),
      rlimits: [],
      labels: {},
      mounts: [],
      patches: [],
      deploymentProfile: '',
      securityProfile: '',
      init: null,
      pullPolicy: 'if-missing',
      detached: false,
      auth: {},
    }
    const set = (target: object, key: string) =>
      function (this: object, value: unknown) {
        Object.assign(target, { [key]: value })
        return this
      }
    const dns = { rebindProtection: set(spec.network.dns, 'rebindProtection') }
    const network = {
      enabled: set(spec.network, 'enabled'),
      policy: set(spec.network, 'policy'),
      dns(apply: (d: typeof dns) => void) {
        apply(dns)
        return this
      },
    }
    const registry = { auth: set(spec, 'auth') }
    return {
      spec,
      image: set(spec.image, 'reference'),
      rootDisk: set(spec.image, 'sizeMib'),
      cpus: set(spec.resources, 'cpus'),
      maxCpus: set(spec.resources, 'maxCpus'),
      memory: set(spec.resources, 'memoryMib'),
      maxMemory: set(spec.resources, 'maxMemoryMib'),
      nestedVirt: set(spec.resources, 'nestedVirt'),
      detached: set(spec, 'detached'),
      user: set(spec.runtime, 'user'),
      security: set(spec, 'securityProfile'),
      ephemeral: set(spec.lifecycle, 'ephemeral'),
      idleTimeoutSeconds: set(spec.lifecycle, 'idleTimeoutSecs'),
      maxDurationSeconds: set(spec.lifecycle, 'maxDurationSecs'),
      label(key: string, value: string) {
        Object.assign(spec.labels, { [key]: value })
        return this
      },
      deploymentProfile(value: string) {
        spec.deploymentProfile = value.replace('-', '_')
        return this
      },
      registry(apply: (r: typeof registry) => void) {
        apply(registry)
        return this
      },
      network(apply: (n: typeof network) => void) {
        apply(network)
        return this
      },
      build() {
        const { maxConnections, ...settings } = spec.network
        return { ...spec, network: { ...settings, maxTcpConnections: maxConnections } }
      },
      create: async () => {
        if (name !== this.name || this.power !== 'missing') throw new Error('Duplicate VM')
        this.spec = spec
        return start()
      },
    }
  }
}
