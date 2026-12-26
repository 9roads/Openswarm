import { randomUUID } from 'node:crypto'
import { existsSync, renameSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { isDeepStrictEqual } from 'node:util'
import {
  NetworkPolicy,
  SandboxNotFoundError,
  SandboxStopTimedOutError,
  type Sandboxes,
  type Sandbox,
} from 'microsandbox'
import type { VmLimits, VmRecord } from '../types/cli.js'
import VmGuest from './guest.js'
import { imageEnvironment, imageRuntime } from './native.js'
import ResearchRuntime from './runtime.js'
import Workspace, { State, MissionWorkspace, stateHome } from './workspace.js'

export const defaults: VmLimits = {
  cpus: 2,
  memoryMiB: 4096,
  diskGiB: 20,
  idleSeconds: 300,
  commandSeconds: 900,
  lifetimeSeconds: 7200,
}

const stopped = ['created', 'stopped', 'crashed']

export class VmPolicy {
  constructor(
    readonly name: string,
    readonly image: string,
    readonly limits: VmLimits,
    readonly purpose: 'mission' | 'setup' = 'mission'
  ) {}

  builder(local: Sandboxes) {
    const { cpus, memoryMiB, diskGiB, idleSeconds, lifetimeSeconds } = this.limits
    if (local.context.kind !== 'local') throw new Error('Remote VMs are not supported')
    return local
      .builder(this.name)
      .image(this.image)
      .registry((r) => r.auth({ kind: 'anonymous' }))
      .rootDisk(diskGiB * 1024)
      .cpus(cpus)
      .maxCpus(cpus)
      .memory(memoryMiB)
      .maxMemory(memoryMiB)
      .nestedVirt(false)
      .detached(this.purpose === 'mission')
      .ephemeral(this.purpose === 'setup')
      .security('restricted')
      .deploymentProfile('multi-tenant')
      .label('openswarm', this.name)
      .user('1000:1000')
      .idleTimeoutSeconds(idleSeconds)
      .maxDurationSeconds(lifetimeSeconds)
      .network((n) =>
        n
          .enabled(true)
          .policy(NetworkPolicy.fromProfiles(['public']))
          .dns((d) => d.rebindProtection(true))
      )
  }

  async verify(vm: Sandbox, local: Sandboxes) {
    const config = await vm.config()
    if (
      vm.name !== this.name ||
      vm.contextKind !== 'local' ||
      config.kind !== 'local' ||
      config.name !== this.name ||
      config.unavailable.length ||
      config.redacted.length
    )
      throw new Error('Cannot verify local VM configuration')
    const { spec } = config
    const expected = await this.builder(local).build()
    // 0.8.7 exposes the same default limit as maxTcpConnections on the builder
    // and maxConnections on a saved local sandbox. Do not ignore other changes.
    const network = { ...(expected.network as Record<string, unknown>) }
    if (network.maxTcpConnections === null) {
      delete network.maxTcpConnections
      network.maxConnections = null
    }
    const { idleSeconds, lifetimeSeconds } = this.limits
    if (
      !isDeepStrictEqual(spec.network, network) ||
      !isDeepStrictEqual(spec.image, expected.image) ||
      !isDeepStrictEqual(spec.resources, expected.resources) ||
      !isDeepStrictEqual(spec.labels, { openswarm: this.name }) ||
      !isDeepStrictEqual(spec.lifecycle, {
        ephemeral: this.purpose === 'setup',
        idleTimeoutSecs: idleSeconds,
        maxDurationSecs: lifetimeSeconds,
      }) ||
      spec.securityProfile !== 'restricted' ||
      spec.deploymentProfile !== 'multi_tenant' ||
      !isDeepStrictEqual(spec.runtime, imageRuntime) ||
      !isDeepStrictEqual(spec.env, imageEnvironment) ||
      !isDeepStrictEqual(spec.rlimits, []) ||
      !isDeepStrictEqual(spec.mounts, []) ||
      !isDeepStrictEqual(spec.patches, []) ||
      !isDeepStrictEqual(spec.vsock ?? [], []) ||
      spec.init !== null ||
      spec.pullPolicy !== 'if-missing'
    )
      throw new Error('VM policy mismatch. Preserve the disk and inspect the local installation.')
  }

  async capacity(vm: Sandbox) {
    const result = await vm.execWith('/usr/local/bin/python3', (b) =>
      b
        .user('1000:1000')
        .cwd('/')
        .timeoutMilliseconds(8000)
        .args([
          '-ISB',
          '-c',
          [
            'import os,json',
            's=os.statvfs("/")',
            'print(json.dumps([os.getuid(),os.getgid(),len(os.sched_getaffinity(0)),int(open("/proc/meminfo").readline().split()[1]),s.f_blocks*s.f_frsize]))',
          ].join('\n'),
        ])
    )
    if (!result.success) throw new Error('VM resource probe failed')
    const [uid, gid, cpus, kib, bytes] = JSON.parse(result.stdout())
    const { memoryMiB, diskGiB } = this.limits
    const memory = memoryMiB * 1024
    const disk = diskGiB * 1024 ** 3
    if (
      uid !== 1000 ||
      gid !== 1000 ||
      cpus !== this.limits.cpus ||
      !Number.isSafeInteger(kib) ||
      kib > memory ||
      kib < memory * 0.8 ||
      !Number.isSafeInteger(bytes) ||
      bytes > disk ||
      bytes < disk * 0.8
    )
      throw new Error('Guest identity or resource limits differ from the requested settings')
    return { cpus, memoryBytes: kib * 1024, diskBytes: bytes }
  }

  resized(changes: { cpus?: string; memory?: string; disk?: string }) {
    const next = { ...this.limits }
    if (changes.cpus !== undefined) {
      if (
        !/^[1-9][0-9]?$/.test(changes.cpus) ||
        Number(changes.cpus) > Math.min(32, availableParallelism())
      )
        throw new Error('Choose a positive whole number of available CPUs, up to 32')
      next.cpus = Number(changes.cpus)
    }
    if (changes.memory !== undefined) {
      if (!/^[1-9][0-9]?GiB$/.test(changes.memory) || Number.parseInt(changes.memory, 10) > 64)
        throw new Error('Specify memory in GiB, between 1GiB and 64GiB')
      next.memoryMiB = Number.parseInt(changes.memory, 10) * 1024
    }
    if (changes.disk !== undefined) {
      if (
        !/^[1-9][0-9]{0,2}GiB$/.test(changes.disk) ||
        Number.parseInt(changes.disk, 10) > 512 ||
        Number.parseInt(changes.disk, 10) < this.limits.diskGiB
      )
        throw new Error('A mission disk can only grow, up to 512GiB')
      next.diskGiB = Number.parseInt(changes.disk, 10)
    }
    return next
  }
}

// A short installation lock protects boot, configuration and dispatch. No
// command holds it while waiting for research output, a push or an API reply.
export default class MissionVm {
  private backend?: Sandboxes

  constructor(
    readonly workspace: MissionWorkspace,
    private runtime = new ResearchRuntime()
  ) {}

  get #lifecycle() {
    return join(this.workspace.stateRoot, 'lifecycle')
  }

  async #local() {
    return (this.backend ??= await this.runtime.ready())
  }

  // Every agent on this mission attaches to the same VM. A different mission,
  // account or setup probe must wait until the current VM is stopped.
  static async #capacity(local: Sandboxes, name?: string) {
    const page = await local.list()
    if (page.nextCursor)
      throw new Error('Too many registered VMs to verify. Inspect local storage.')
    for (const vm of page.sandboxes) {
      if (vm.name === name) continue
      if (!stopped.includes(await vm.status()))
        throw new Error('Another mission VM is busy. Wait or stop it before starting this mission.')
    }
  }

  static async setup() {
    State.privateDirectory(stateHome)
    const runtime = new ResearchRuntime()
    const doctor = await runtime.doctor()
    const local = await runtime.ready()
    // The setup probe never holds participant work. Let the runtime remove
    // its disk even when the installer dies before reaching the finally block.
    const policy = new VmPolicy(
      'check-' + randomUUID().slice(0, 8),
      runtime.image,
      { ...defaults, idleSeconds: 30, lifetimeSeconds: 120 },
      'setup'
    )
    const unlock = await Workspace.reserve(join(stateHome, 'lifecycle'))
    let vm
    try {
      await this.#capacity(local)
      vm = await policy.builder(local).create()
    } finally {
      unlock()
    }
    try {
      await policy.verify(vm, local)
      const effective = await policy.capacity(vm)
      // Install Git and uv only on the persistent mission disk, once.
      return { ...doctor, effective, verified: true }
    } finally {
      await vm.destroy({ timeoutMs: 10000 })
    }
  }

  get #state() {
    return State.read<VmRecord>(this.workspace.vm)
  }

  #identity(vm: Sandbox, state: VmRecord) {
    const record = this.workspace.currentRegistration()
    if (vm.contextKind !== 'local' || vm.name !== record.name || (state.id && state.id !== vm.id))
      throw new Error('VM identity changed. The original workspace will not be replaced.')
  }

  async #verify(vm: Sandbox, state: VmRecord, persist = true) {
    this.#identity(vm, state)
    if (state.image !== this.runtime.image)
      throw new Error('Guest image changed. Keep the existing disk and use its matching release.')
    if (state.provisioned && state.helpers !== this.runtime.fingerprint)
      throw new Error(
        'Guest tools belong to a different release. Keep this disk and use its original verified OpenSwarm installation.'
      )
    const local = await this.#local()
    const policy = new VmPolicy(vm.name, state.image, state.limits)
    if (!state.changes) {
      await policy.verify(vm, local)
      return policy
    }
    // A crash between an SDK resize and the host write can leave either
    // configuration persisted. Only these two, already authorized, are legal.
    const pending = new VmPolicy(vm.name, state.image, state.changes)
    let current = policy
    try {
      await pending.verify(vm, local)
      current = pending
    } catch {
      await policy.verify(vm, local)
    }
    state.limits = current.limits
    delete state.changes
    if (persist) State.save(this.workspace.vm, state)
    return current
  }

  async #powerOff(vm: Sandbox, state: VmRecord) {
    this.#identity(vm, state)
    const initial = await vm.info()
    if (stopped.includes(initial.status)) return initial.status
    if (initial.status === 'paused') await vm.resume()
    try {
      await vm.stopWithTimeout(10000)
    } catch (error) {
      if (!(error instanceof SandboxStopTimedOutError)) throw error
      const current = await vm.info()
      if (stopped.includes(current.status)) return current.status
      if (
        current.id !== initial.id ||
        (current.status !== 'draining' && current.updatedAt !== initial.updatedAt)
      )
        throw new Error('VM run changed while stopping. Check openswarm vm status.')
      process.stderr.write(
        'Graceful shutdown timed out. Stopping this VM may lose unsaved in-memory work.\n'
      )
      await vm.killWithTimeout(5000)
    }
    const status = await vm.status()
    if (!stopped.includes(status))
      throw new Error('Shutdown unresolved. Check openswarm vm status.')
    return status
  }

  // The host can stop its own local VM even after revocation or loss of the
  // network. A detached boot can survive a crash before last-vm is written.
  static async stopLocal(
    api: string,
    { mission, attempt }: { mission?: string; attempt?: string },
    runtime = new ResearchRuntime(),
    root = stateHome
  ) {
    const unlock = await Workspace.reserve(join(State.privateDirectory(root), 'lifecycle'))
    try {
      const candidates = Workspace.all(root)
        .filter((row) => row.api === api && (!mission || row.slug === mission))
        .map((row) => new MissionWorkspace(row, '', root))
        .filter(
          (workspace) =>
            !attempt || workspace.members().some((member) => existsSync(member.path(attempt)))
        )
      if (!candidates.length) throw new Error('Specify the registered --mission SLUG to stop')
      const local = await runtime.ready()
      let selected: MissionWorkspace | undefined
      if (candidates.length === 1) selected = candidates[0]
      else {
        const page = await local.list()
        if (page.nextCursor) throw new Error('Specify --mission or --attempt to identify this VM.')
        for (const vm of page.sandboxes) {
          const project = candidates.find((p) => p.record.name === vm.name)
          if (!project || stopped.includes(await vm.status())) continue
          if (selected) throw new Error('Multiple VMs are running. Specify --mission or --attempt.')
          selected = project
        }
        const last = join(root, 'last-vm')
        if (!selected && existsSync(last)) {
          const id = State.read<string>(last)
          selected = candidates.find((p) => p.record.id === id)
        }
      }
      if (!selected) throw new Error('Specify the registered --mission SLUG to stop')
      return await new MissionVm(selected, runtime).#stop(local)
    } finally {
      unlock()
    }
  }

  async #stop(local: Sandboxes) {
    const state = this.#state
    const vm = await local.get(this.workspace.record.name)
    this.#identity(vm, state)
    state.manualStop = true
    State.save(this.workspace.vm, state)
    const status = await this.#powerOff(vm, state)
    return { id: vm.id, name: vm.name, status, manualStop: true }
  }

  async stop() {
    const local = await this.#local()
    const unlock = await Workspace.reserve(this.#lifecycle)
    try {
      return await this.#stop(local)
    } finally {
      unlock()
    }
  }

  async status() {
    const state = this.#state
    const local = await this.#local()
    const vm = await local.get(this.workspace.record.name)
    this.#identity(vm, state)
    const { status } = await vm.info()
    const running = status === 'running'
    const metrics = running ? await vm.metrics().catch(() => undefined) : undefined
    const storage = await vm.storageUsage()
    const verified = await this.#verify(vm, state, false).then(
      () => true,
      () => false
    )
    const uptime = metrics?.uptimeMs ?? (state.startedAt ? Date.now() - state.startedAt : 0)
    return {
      id: vm.id,
      name: vm.name,
      status,
      manualStop: state.manualStop,
      limits: state.limits,
      verified,
      provisioned: Boolean(state.provisioned),
      tools: state.tools,
      image: state.image,
      remainingSeconds: running
        ? Math.max(0, Math.floor(state.limits.lifetimeSeconds - uptime / 1000))
        : 0,
      diskBytes: metrics?.upperUsedBytes ?? null,
      allocatedBytes: Number(storage.allocatedBytes ?? 0),
      memoryLimitBytes: metrics?.memoryLimitBytes ?? null,
      operation: this.workspace.operation,
    }
  }

  async open(intent: 'join' | 'start' | 'wake') {
    // Serialize preparation for this disk without preventing an explicit stop
    // while a package download or tool verification is in progress.
    const release = await Workspace.reserve(join(this.workspace.directory, 'boot'), 60000)
    try {
      const { vm, policy, state } = await this.#launch(intent)
      if (!state.prepared) await this.#prepare(vm, policy, state)
      const expires = state.startedAt! + state.limits.lifetimeSeconds * 1000
      return (attempt?: string, source?: string) =>
        new VmGuest(
          vm,
          state.limits,
          state.image,
          expires,
          () => this.#dispatch(state),
          (bytes) => this.runtime.checkDisk(bytes),
          attempt,
          source
        )
    } finally {
      release()
    }
  }

  async #bootPolicy(vm: Sandbox, state: VmRecord, boot: boolean) {
    try {
      return await this.#verify(vm, state)
    } catch (error) {
      if (boot) await this.#powerOff(vm, state)
      throw error
    }
  }

  async #launch(intent: 'join' | 'start' | 'wake') {
    const local = await this.#local()
    const unlock = await Workspace.reserve(this.#lifecycle, 60000)
    try {
      // Another join may have completed or the original disk may have been
      // removed while we waited. Check before writing state or creating a VM.
      const record = this.workspace.currentRegistration()
      if (!existsSync(this.workspace.vm)) {
        if (intent !== 'join' || record.joined)
          throw new Error('Missing VM registration. Check openswarm workspace.')
        State.save(this.workspace.vm, {
          image: this.runtime.image,
          limits: defaults,
          manualStop: false,
        })
      }
      const state = this.#state
      if (!state.provisioned && (record.joined || intent === 'wake'))
        throw new Error('Use join to finish provisioning this mission.')
      if (state.manualStop && intent !== 'start')
        throw new Error('The VM was stopped manually. Use openswarm vm start.')
      let vm = await local.get(record.name).catch((error) => {
        if (
          error instanceof SandboxNotFoundError &&
          !state.id &&
          !record.joined &&
          intent === 'join'
        )
          return null
        throw error
      })
      let boot = false
      if (!vm) {
        await MissionVm.#capacity(local, record.name)
        this.runtime.checkHost(state.limits.memoryMiB, state.limits.diskGiB * 1024)
        vm = await new VmPolicy(record.name, state.image, state.limits).builder(local).create()
        boot = true
      }
      this.#identity(vm, state)
      const policy = await this.#bootPolicy(vm, state, boot)
      if (!state.id) {
        state.id = vm.id
        State.save(this.workspace.vm, state)
      }
      const info = await vm.info()
      if (stopped.includes(info.status)) {
        const ended = Date.parse(info.updatedAt ?? '')
        if (
          intent !== 'start' &&
          (info.status === 'crashed' ||
            (state.startedAt &&
              (!Number.isFinite(ended) ||
                ended - state.startedAt >= state.limits.lifetimeSeconds * 1000 - 1000)))
        )
          throw new Error(
            'The last VM run ended unexpectedly or reached its lifetime. Inspect status and use openswarm vm start.'
          )
        await MissionVm.#capacity(local, record.name)
        this.runtime.checkHost(state.limits.memoryMiB, 0)
        state.prepared = false
        delete state.run
        State.save(this.workspace.vm, state)
        vm = await local.startDetached(vm.name)
        this.#identity(vm, state)
        await this.#bootPolicy(vm, state, true)
        boot = true
      } else if (info.status !== 'running')
        throw new Error('VM is ' + info.status + '. Wait for a terminal state or stop it.')
      if (vm.ownsLifecycle) await vm.detach()
      if (!state.startedAt || !state.run || boot) {
        // The SDK timestamps can have one-second precision. Two boots within
        // that second must invalidate all handles from the previous boot.
        state.run = randomUUID()
        state.prepared = false
        const run = await vm.info()
        const updated = Date.parse(run.updatedAt ?? '')
        state.startedAt = Number.isFinite(updated) ? updated : Date.now()
      }
      state.manualStop = false
      State.save(this.workspace.vm, state)
      State.save(join(this.workspace.stateRoot, 'last-vm'), record.id)
      return { vm, policy, state }
    } finally {
      unlock()
    }
  }

  #current(state: VmRecord) {
    const current = this.#state
    if (
      !state.id ||
      current.id !== state.id ||
      !state.run ||
      current.run !== state.run ||
      current.startedAt !== state.startedAt ||
      current.manualStop
    )
      throw new Error('VM session changed. Check openswarm vm status before retrying.')
    return current
  }

  async #prepare(vm: Sandbox, policy: VmPolicy, state: VmRecord) {
    let tools: VmRecord['tools']
    try {
      await policy.capacity(vm)
      tools = state.provisioned ? await this.runtime.verify(vm) : await this.runtime.provision(vm)
    } catch (error) {
      const release = await Workspace.reserve(this.#lifecycle)
      try {
        const current = this.#state
        if (current.id === state.id && current.run === state.run && !current.manualStop)
          await this.#powerOff(vm, current)
      } finally {
        release()
      }
      throw error
    }
    const unlock = await Workspace.reserve(this.#lifecycle)
    try {
      const current = this.#current(state)
      this.#identity(vm, current)
      if ((await vm.status()) !== 'running')
        throw new Error('VM stopped during setup. Check openswarm vm status.')
      current.helpers = this.runtime.fingerprint
      current.tools = tools
      current.provisioned = true
      current.prepared = true
      State.save(this.workspace.vm, current)
    } finally {
      unlock()
    }
  }

  async #dispatch(state: VmRecord) {
    const release = await Workspace.reserve(this.#lifecycle)
    try {
      const current = this.#current(state)
      if (!current.provisioned || !current.prepared)
        throw new Error('Guest preparation is incomplete. Check openswarm vm status.')
      return release
    } catch (error) {
      release()
      throw error
    }
  }

  protected async confirm(id: string, description: string) {
    if (!process.stdin.isTTY || !process.stderr.isTTY)
      throw new Error('This change needs participant confirmation at an interactive terminal.')
    const terminal = createInterface({ input: process.stdin, output: process.stderr })
    try {
      const phrase = 'confirm ' + id + ' ' + randomUUID().slice(0, 8)
      const answer = await terminal.question(description + '\nType ' + phrase + ' to proceed: ', {
        signal: AbortSignal.timeout(60000),
      })
      if (answer !== phrase) throw new Error('Cancelled. No changes were made.')
    } finally {
      terminal.close()
    }
  }

  async configure(changes: { cpus?: string; memory?: string; disk?: string }) {
    const local = await this.#local()
    let unlock: (() => void) | undefined = await Workspace.reserve(this.#lifecycle)
    try {
      let state = this.#state
      let vm = await local.get(this.workspace.record.name)
      const policy = await this.#verify(vm, state)
      const before = state.limits
      const limits = policy.resized(changes)
      if (isDeepStrictEqual(limits, before)) return { id: vm.id, limits, changed: false }
      if ((await vm.status()) !== 'stopped')
        throw new Error('Stop this VM before changing its resources.')
      this.runtime.checkHost(limits.memoryMiB, (limits.diskGiB - before.diskGiB) * 1024)
      if (
        limits.cpus > before.cpus ||
        limits.memoryMiB > before.memoryMiB ||
        limits.diskGiB > before.diskGiB
      ) {
        // Never block a stop for another mission while the participant is
        // reading a prompt. Revalidate the exact proposal after reacquiring.
        const id = vm.id
        unlock()
        unlock = undefined
        await this.confirm(
          vm.id,
          'Increase resources on ' +
            vm.name +
            ' from ' +
            JSON.stringify(before) +
            ' to ' +
            JSON.stringify(limits) +
            '? Disk growth is permanent.'
        )
        unlock = await Workspace.reserve(this.#lifecycle)
        const current = this.#state
        vm = await local.get(this.workspace.record.name)
        await this.#verify(vm, current)
        if (
          vm.id !== id ||
          current.run !== state.run ||
          !isDeepStrictEqual(current.limits, before) ||
          (await vm.status()) !== 'stopped'
        )
          throw new Error(
            'VM changed during confirmation. Review the current limits and try again.'
          )
        state = current
        this.runtime.checkHost(limits.memoryMiB, (limits.diskGiB - before.diskGiB) * 1024)
      }
      const request = {
        cpus: limits.cpus,
        maxCpus: limits.cpus,
        memory: limits.memoryMiB,
        maxMemory: limits.memoryMiB,
        ...(limits.diskGiB !== before.diskGiB && { rootDiskSize: limits.diskGiB * 1024 }),
        policy: 'next_start' as const,
      }
      const plan = await vm.modify({ ...request, dryRun: true })
      if (plan.conflicts.length || plan.changes.some((c) => c.disposition === 'unsupported'))
        throw new Error('Unsupported resize. The mission disk has been preserved.')
      state.changes = limits
      State.save(this.workspace.vm, state)
      const { applied } = await vm.modify(request)
      if (!applied) throw new Error('VM resize was not applied')
      await this.#verify(vm, state)
      if (!isDeepStrictEqual(limits, state.limits))
        throw new Error('VM resize could not be verified')
      return { id: vm.id, before, limits, changed: true }
    } finally {
      unlock?.()
    }
  }

  #checkClosed() {
    const closed = ['released', 'expired', 'lease_lost', 'completed', 'restricted', 'suspended']
    for (const member of this.workspace.members()) {
      if (
        member.operation ||
        member
          .attempts()
          .some(
            (s) =>
              s.pending || s.closing || typeof s.ready !== 'boolean' || !closed.includes(s.outcome)
          )
      )
        throw new Error('Resolve outstanding work and receipts before removing this VM.')
    }
  }

  #archive(id: string) {
    const { directory, stateRoot } = this.workspace
    renameSync(directory, join(stateRoot, 'removed-' + randomUUID()))
    return { removed: id }
  }

  async remove(id: string, inspect: () => Promise<void>) {
    const local = await this.#local()
    let state = this.#state
    if (!state.id || id !== state.id)
      throw new Error('Provide the exact VM ID from openswarm vm status.')
    this.#checkClosed()
    const { directory, record } = this.workspace
    const marker = join(directory, 'removal')
    const intent = () => ({
      id,
      name: record.name,
      workspace: record.id,
      run: state.run,
      startedAt: state.startedAt,
    })
    let vm = await local.get(record.name).catch((error) => {
      if (error instanceof SandboxNotFoundError && existsSync(marker)) return null
      throw error
    })
    if (!vm) {
      // The SDK may have removed the disk before the original CLI could
      // archive its journal. Only finish that exact, already confirmed run.
      const release = await Workspace.reserve(this.#lifecycle)
      try {
        const page = await local.list()
        if (
          local.context.kind !== 'local' ||
          !state.run ||
          !isDeepStrictEqual(this.#state, state) ||
          !isDeepStrictEqual(State.read(join(directory, 'registration')), record) ||
          !isDeepStrictEqual(State.read(marker), intent()) ||
          page.nextCursor ||
          page.sandboxes.some((disk) => disk.name === record.name || disk.id === id)
        )
          throw new Error('Cannot verify the confirmed VM removal. Preserve the registration.')
        return this.#archive(id)
      } finally {
        release()
      }
    }
    this.#identity(vm, state)
    // A long settlement check can outlast the idle timeout. Wake only an
    // existing disk through the normal policy and bind consent to that boot.
    if ((await vm.status()) === 'stopped' && !state.manualStop) {
      await this.open('wake')
      state = this.#state
      vm = await local.get(record.name)
      this.#identity(vm, state)
      if (state.id !== id) throw new Error('VM identity changed. Check openswarm vm status.')
    }
    if ((await vm.status()) !== 'running')
      throw new Error('Use openswarm vm start to inspect drafts before removal.')
    await inspect()
    await this.confirm(
      id,
      'Permanently remove ' +
        vm.name +
        ' for ' +
        this.workspace.record.slug +
        '? All agents will lose their drafts, scratch data, caches, squash backups and guest Git history.'
    )
    // Also cover changes during the participant's confirmation window.
    await inspect()
    const unlock = await Workspace.reserve(this.#lifecycle)
    try {
      const current = this.#current(state)
      this.#checkClosed()
      const target = await local.get(record.name)
      await this.#powerOff(target, current)
      this.#identity(target, current)
      State.save(marker, intent())
      await target.destroy({ timeoutMs: 10000 })
      return this.#archive(id)
    } finally {
      unlock()
    }
  }
}
