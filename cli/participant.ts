import { randomUUID } from 'node:crypto'
import { existsSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { digest, oidPattern, type MissionInfo } from '../lib/protocol.js'
import type { Attempt, AttemptState, Operation, Invocation, Receipt } from '../types/cli.js'
import Arguments from './arguments.js'
import { ArtifactClient } from './artifacts.js'
import type { Client } from './client.js'
import GuestFiles from './files.js'
import { Git } from './git.js'
import GitTransport from './git_transport.js'
import { OutcomeUnknown } from './guest.js'
import Investigation from './investigation.js'
import LfsClient from './lfs.js'
import Publication from './publication.js'
import MissionVm from './sandbox.js'
import Workspace, { State, uuid, type MissionWorkspace } from './workspace.js'

const inspection = new Set(['read', 'ls', 'diff'])

export default class Participant {
  async #stdin(max: number) {
    const chunks: Buffer[] = []
    let length = 0
    for await (const chunk of process.stdin) {
      length += chunk.byteLength
      if (length > max) throw new Error('Input exceeds ' + max + ' bytes')
      chunks.push(chunk)
    }
    return Buffer.concat(chunks)
  }

  readonly path: string
  readonly vm: MissionVm
  readonly investigation: Investigation
  attemptId?: string

  constructor(
    private api: Client,
    private project: MissionWorkspace,
    private info: MissionInfo,
    private input: Invocation
  ) {
    this.path = '/missions/' + project.record.slug
    this.vm = new MissionVm(project)
    this.investigation = new Investigation(project, api, this.path)
    this.attemptId = input.flags.attempt
  }

  #allow(info = this.info) {
    const { command } = this.input
    if (inspection.has(command) || command === 'mission readme') return
    if (
      info.guest.workspace !== true ||
      (command === 'exec' && info.guest.exec !== true) ||
      (command === 'run' && (!info.filePolicy || info.guest.run !== true))
    )
      throw new Error(
        'Guest operation unavailable. Check the mission policy and participation status.'
      )
  }

  async #refresh() {
    const info = await this.api.request<MissionInfo>(this.path)
    this.project.check(info)
    this.#allow(info)
    return info
  }

  async #changes() {
    const { flags } = this.input
    const name = flags.reader ? ['reader', flags.reader] : ['attempt', flags.attempt]
    const file = join(
      this.project.journal,
      'cursor-' + digest(JSON.stringify([this.project.agent, ...name]))
    )
    const release = await Workspace.reserve(file + '.lock')
    try {
      const since = flags.since ?? (existsSync(file) ? State.read<string>(file) : '0')
      const result = await this.api.request<{ cursor: string }>(
        this.path + '/changes?since=' + encodeURIComponent(since)
      )
      if (flags.since === undefined)
        await this.project.withRegistration(() => State.save(file, result.cursor))
      return result
    } finally {
      release()
    }
  }

  async #update(state: AttemptState) {
    const { command, args, flags } = this.input
    const path = this.project.path(state.id)
    const release = await Workspace.reserve(path + '.update')
    try {
      this.project.currentRegistration()
      const action = command === 'heartbeat' ? 'renew' : command
      const update = await this.api.request<{
        id: string
        expiresAt: string
        progress?: string
        outcome?: string
      }>(this.path + '/attempts/' + state.id + '/' + action, {
        generation: state.generation,
        progress: command === 'progress' ? args[0] : undefined,
        reason: flags.reason,
      })
      if (update.id !== state.id) throw new Error('Unexpected attempt update')
      // Heartbeats can proceed during a run or upload. Their results must
      // never overwrite a new commit, ticket, generation or final outcome.
      if (command === 'release') State.save(path, { ...state, ...update })
      else {
        const { expiresAt, progress } = update
        State.save(path + '.lease', {
          expiresAt,
          progress: progress ?? this.project.state(state.id).progress,
        })
      }
      return update
    } finally {
      release()
    }
  }

  async dispatch() {
    const { project, info, api, path } = this
    const {
      command,
      args: [arg],
      flags,
    } = this.input
    const offset = encodeURIComponent(flags.offset ?? '0')
    switch (command) {
      case 'decide':
        return this.investigation.decide(flags.key, flags.offset, flags.checks)
      case 'active':
        return api.request(path + '/attempts?offset=' + offset)
      case 'search':
        return api.request(path + '/search?q=' + encodeURIComponent(arg) + '&offset=' + offset)
      case 'inspect':
        return api.request(
          path +
            '/contributions/' +
            Arguments.full(arg) +
            '?offset=' +
            offset +
            '&links=' +
            encodeURIComponent(flags.links ?? '0') +
            '&files=' +
            encodeURIComponent(flags.files ?? '0')
        )
      case 'changes':
        return this.#changes()
      case 'status': {
        if (arg) {
          if (!uuid.test(arg)) throw new Error('Expected a receipt ID')
          const receipt = await api.request<Receipt>(path + '/pushes/' + arg)
          if (receipt.id !== arg) throw new Error('Unexpected receipt identity')
          return receipt
        }
        const { id } = this.#select()
        const unlock = await Workspace.reserve(project.path(id) + '.publication')
        try {
          project.currentRegistration()
          return await new Publication(api, info, project, project.choose(id)).reconcile()
        } finally {
          unlock()
        }
      }
      case 'heartbeat':
      case 'progress':
        return this.#update(this.#select())
      case 'handoff':
        return project.withRegistration(() => ({
          handoff: project.handoff(this.#select().id, arg),
        }))
      case 'recover':
        // A reauthorized owner can acknowledge an abandoned process on the
        // same stopped disk. This never grants access to the old agent's lease.
        return this.#recover(flags.attempt ? project.state(flags.attempt) : this.#select(), arg)
    }
    // Refuse a paused write before trying to consume a participant's stdin.
    // Lease release and explicit inspection of an existing disk remain possible.
    if (command !== 'release' && command !== 'vm start') this.#allow()
    const input =
      command === 'write'
        ? await this.#stdin(16 * 1024 * 1024)
        : ['edit', 'patch'].includes(command)
          ? await this.#stdin(1024 * 1024)
          : undefined
    const decision = command === 'start' ? this.investigation.start(flags) : undefined
    try {
      const unlock = await this.#reserve()
      try {
        const operation = project.operation
        if (
          operation &&
          !inspection.has(command) &&
          !['vm start', 'mission readme'].includes(command)
        )
          throw new OutcomeUnknown(
            'Unresolved ' +
              operation.command +
              ' on ' +
              operation.target +
              '. Inspect openswarm status before recover ' +
              operation.id
          )
        if (command === 'release') {
          const { id } = this.#select()
          const done = await Workspace.reserve(project.path(id) + '.publication')
          try {
            const current = project.choose(id)
            if (current.pending || current.closing)
              throw new Error('Reconcile the receipt before releasing the lease.')
            return await this.#update(current)
          } finally {
            done()
          }
        }
        if (command === 'vm start') {
          // A deliberate stop requires an explicit restart even for fixed
          // reads. A joined disk can never be provisioned again by start.
          const { workspace, exec, run } = info.guest
          const paused =
            project.record.joined && workspace === false && exec === false && run === false
          if (!paused) this.#allow()
          await this.vm.open('start')
          const status = await this.vm.status()
          if (paused)
            return {
              ...status,
              notice: 'Mission paused. Only fixed draft inspection is available.',
            }
          return status
        }
        if (command === 'vm remove') {
          for (const member of project.members()) await this.#settle(member)
          return await this.vm.remove(arg, () => this.#inspect())
        }
        if (command === 'join') {
          GitTransport.validate(info)
          const open = await this.vm.open('join')
          const current = await this.#refresh()
          const result = await new Git(open(), project.directory, '').join(current, flags.pseudonym)
          project.completeJoin()
          return result
        }
        if (command === 'mission readme') {
          const open = await this.vm.open('wake')
          const current = await this.#refresh()
          const text = await new Git(open(), project.directory, '').readme(current)
          return { instructions: current.instructions, text }
        }
        if (command === 'fetch' || flags.source) {
          const oid = Arguments.full(flags.source ?? arg)
          await api.request(path + '/contributions/' + oid)
          const open = await this.vm.open('wake')
          if (!inspection.has(command)) await this.#refresh()
          const git = new Git(open(undefined, oid), project.directory, '')
          if (command === 'fetch') return await git.checkout(info, oid)
          await git.check()
          return await this.#files(git)
        }
        if (decision || command === 'resume') return await this.#checkout(decision)
        // A reauthorized owner must be able to inspect the exact interrupted
        // draft before acknowledging it, even if the original grant is gone.
        const recovering =
          inspection.has(command) && operation && operation.target === flags.attempt
        const id = recovering ? operation.target : this.#select().id
        // The work lock prevents competing mutations. A host-only status read can
        // still run while a participant is waiting on a long guest command.
        const release = ['push', 'squash'].includes(command)
          ? await Workspace.reserve(project.path(id) + '.publication')
          : undefined
        try {
          const state = recovering ? project.state(id) : project.choose(id)
          const publication = new Publication(api, info, project, state)
          if (['push', 'squash'].includes(command)) {
            const receipt = await publication.reconcile(true)
            if (receipt) return receipt
          }
          if (!state.ready)
            throw new Error('Use openswarm resume ' + id + ' to finish setting up the worktree.')
          if (!inspection.has(command)) await this.#authorize(state)
          return await this.#perform(state, publication, input)
        } finally {
          release?.()
        }
      } finally {
        unlock()
      }
    } finally {
      decision?.unlock()
    }
  }

  #select() {
    const state = this.project.choose(this.attemptId)
    this.attemptId = state.id
    return state
  }

  #location(member: MissionWorkspace) {
    const agent = member.profile ? ' --agent ' + member.profile : ''
    return 'openswarm' + agent + ' --mission ' + member.record.slug
  }

  // Keep the entire command exclusive within one agent. Only repository
  // preparation and shared source snapshots need to wait for other agents.
  async #reserve() {
    const { command, flags } = this.input
    const { project } = this
    const locks: Array<() => void> = []
    const release = () => {
      for (const unlock of locks.reverse()) unlock()
    }
    try {
      if (command === 'vm remove') {
        // Freeze membership before taking the work locks. A new join cannot
        // register a journal between the settlement check and destruction.
        locks.push(Workspace.lockCheckout(join(project.stateRoot, 'register-' + project.record.id)))
        project.currentRegistration()
        for (const member of project.members()) {
          locks.push(Workspace.lockCheckout(join(member.journal, 'work')))
          const operation = member.operation
          if (operation)
            throw new OutcomeUnknown(
              'Resolve outstanding operations before removing the shared VM. Check ' +
                this.#location(member) +
                ' vm status for operation ' +
                operation.id +
                ' on attempt ' +
                operation.target +
                '.'
            )
          // Status and heartbeat can run during guest work. Keep their locks
          // through inspection, confirmation and archival, even for an attempt
          // whose settlement has already returned.
          for (const id of member.attemptIds()) {
            const file = member.path(id)
            locks.push(Workspace.lockCheckout(file + '.publication'))
            locks.push(Workspace.lockCheckout(file + '.update'))
          }
        }
      } else {
        // The first join can spend eight minutes provisioning the shared disk.
        const joining = command === 'join'
        const wait = joining ? 600000 : 60000
        locks.push(await Workspace.reserve(join(project.journal, 'work'), joining ? wait : 0))
        project.currentRegistration()
        if (
          flags.source ||
          ['join', 'mission readme', 'fetch', 'start', 'resume'].includes(command)
        )
          locks.push(await Workspace.reserve(join(project.directory, 'repository'), wait))
      }
      return release
    } catch (error) {
      release()
      throw error
    }
  }

  // Direct grants and admissions can outlive a lease. A screened base may
  // still be private after release. Check every attempt without renewing it.
  async #settle(project: MissionWorkspace) {
    for (const state of project.attempts()) {
      const { id } = state
      const file = project.path(id)
      try {
        const publication = state.pending && new Publication(this.api, this.info, project, state)
        const base = state.pending?.tip ?? (state.screening ? state.base : undefined)
        const suffix = base ? '?base=' + base : ''
        const result = await this.api.readForRemoval<{
          id: string
          generation: number
          settled: boolean
        }>(this.path + '/attempts/' + id + '/settlement' + suffix)
        if (result.id !== id || result.generation !== state.generation || result.settled !== true)
          throw new Error(
            'Resolve outstanding work or unpublished submissions before removing this VM.'
          )
        if (publication) await publication.recoverPublished()
        if (state.closing || ['active', 'screening'].includes(state.outcome))
          State.save(file, { ...state, closing: false, outcome: 'lease_lost' })
      } catch (error) {
        if (error instanceof Error)
          error.message += ' Check ' + this.#location(project) + ' --attempt ' + id + ' status.'
        throw error
      }
    }
  }

  async #inspect() {
    const open = await this.vm.open('wake')
    const { project } = this
    const repo = new Git(open(), project.directory, '')
    await repo.inspectRemoval(project.members().flatMap((member) => member.attempts()))
  }

  #live(id: string) {
    return this.api.request<Attempt>(this.path + '/attempts/' + id + '/resume', {})
  }

  #match(state: AttemptState, active: Attempt) {
    if (
      active.id !== state.id ||
      active.generation !== state.generation ||
      active.outcome !== 'active' ||
      (active.base !== state.base && !state.screening) ||
      (active.base !== null && !oidPattern.test(active.base))
    )
      throw new Error('Attempt lease changed. Check openswarm status.')
  }

  async #authorize(state: AttemptState, refresh = false) {
    if (
      state.outcome !== 'active' ||
      state.closing ||
      (state.pending && this.input.command !== 'push')
    )
      throw new Error('Attempt closed or publication pending. Check openswarm status.')
    if (refresh) await this.#refresh()
    this.#match(state, await this.#live(state.id))
  }

  async #checkout(decision?: ReturnType<Investigation['start']>) {
    const { api, project, path, info } = this
    const {
      args: [arg],
      flags,
    } = this.input
    const request = decision
      ? {
          base: arg === 'fresh' ? null : Arguments.full(arg),
          intent: Arguments.required(flags.intent, '--intent'),
          scope: flags.scope,
          key: decision.key,
          activity: decision.activity,
          decision: decision.decision,
        }
      : undefined
    if (request?.base === null && request.activity === 'verify')
      throw new Error('Verification needs the full commit ID of the published result.')
    const known = !request && existsSync(project.path(arg)) ? project.choose(arg) : undefined
    const resumed = request ? undefined : await this.#live(arg)
    if (known && resumed) {
      if (known.pending || known.closing) throw new Error('Check openswarm status before resuming.')
      this.#match(known, resumed)
    }
    const open = await this.vm.open('wake')
    await this.#refresh()
    const active = resumed ?? (await api.request<Attempt>(path + '/attempts', request))
    if (active.outcome !== 'active')
      throw new Error('Attempt already closed. Use a fresh decision key.')
    if (
      !uuid.test(active.id) ||
      (active.base !== null && !oidPattern.test(active.base)) ||
      !Number.isSafeInteger(active.generation) ||
      (resumed && active.id !== arg)
    )
      throw new Error('Invalid attempt response')
    const id = (this.attemptId = active.id)
    const file = project.path(id)
    const unlock = await Workspace.reserve(file + '.publication')
    try {
      const state: AttemptState = existsSync(file)
        ? project.choose(id)
        : { ...active, agent: project.agent, workspace: project.record.id, ready: false }
      if (state.pending || state.closing || state.outcome !== 'active')
        throw new Error('Check openswarm status before resuming.')
      this.#match(state, active)
      if (!existsSync(file)) State.save(file, state)
      const git = new Git(open(id), project.directory, file)
      // A previously completed checkout is never silently recreated.
      if (state.ready) await git.check()
      if (resumed) this.#match(state, await this.#live(id))
      const result = await git.worktree(info, { ...active, base: state.base })
      if (!state.ready) State.save(file, { ...state, ready: true })
      return result
    } finally {
      unlock()
    }
  }

  async #files(git: Git) {
    const { command, args, flags } = this.input
    const files = new GuestFiles(git.guest, this.info)
    if (command === 'ls') return files.list(args[0])
    if (command === 'read') return files.read(args[0], flags.lines)
    if (command === 'lfs pull') return new LfsClient(this.api, git, this.info).pull(args)
    throw new Error('Unexpected source command')
  }

  async #perform(state: AttemptState, publication: Publication, input?: Buffer) {
    const { project, info, api, path } = this
    const { command, args, flags } = this.input
    const open = await this.vm.open('wake')
    const guest = open(state.id)
    const git = new Git(guest, project.directory, project.path(state.id))
    await git.check()
    if (command === 'read' || command === 'ls') return this.#files(git)
    if (command === 'diff') return git.diff()
    const authorize = () => this.#authorize(state, true)
    await authorize()
    const mutate = async (action: () => Promise<void>, label?: string) => {
      // Uploads can outlive a lease or cross a mission pause. Check at the
      // point where the guest pointer, index or HEAD would change.
      await authorize()
      return this.#record(state.id, action, label)
    }
    const storage = new ArtifactClient(api, path, git, info, mutate)
    if (command === 'artifact add') return storage.add(args[0])
    if (command === 'artifact get') return storage.get(args[0], flags.output!)
    if (command === 'push') {
      // Rewriting the guest commit happens before there is a publication
      // request. Its outcome cannot be resolved by a server receipt.
      if (flags.externalize) await publication.squash(git, storage)
      return publication.push(git, flags, authorize, (tip) =>
        mutate(() => git.nextDraft(state, tip), 'next draft')
      )
    }
    const files = new GuestFiles(guest, info)
    return this.#record(state.id, async () => {
      switch (command) {
        case 'lfs pull':
          return this.#files(git)
        case 'exec':
        case 'run':
          return guest.execute(
            command === 'run' ? files.recipe(args[0], args.slice(1)) : args,
            Number(flags.timeout ?? 900)
          )
        case 'write':
          return files.write(args[0], input!, flags.expect, flags.parents)
        case 'edit':
          return files.edit(args[0], input!, flags.expect!)
        case 'patch':
          return files.patch(input!)
        case 'clean':
          return files.clean()
        case 'squash':
          return publication.squash(git)
        default:
          throw new Error('Unknown guest command')
      }
    })
  }

  async #record<T>(target: string, action: () => Promise<T>, command = this.input.command) {
    const file = join(this.project.journal, 'operation')
    const operation: Operation = {
      id: randomUUID(),
      pid: process.pid,
      target,
      command,
      startedAt: new Date().toISOString(),
    }
    State.save(file, operation)
    let unknown = false
    try {
      return await action()
    } catch (error) {
      unknown = error instanceof OutcomeUnknown
      throw error
    } finally {
      if (!unknown) unlinkSync(file)
    }
  }

  async #recover(state: AttemptState, id: string) {
    const unlock = Workspace.lockCheckout(join(this.project.journal, 'work'))
    try {
      const operation = this.project.operation
      if (!uuid.test(id) || !operation || operation.id !== id || operation.target !== state.id)
        throw new Error('Use the exact unresolved operation ID from openswarm status.')
      const { status } = await this.vm.status()
      if (!['stopped', 'crashed'].includes(status))
        throw new Error(
          'Inspect the affected worktree and use openswarm vm stop before acknowledging an unknown operation.'
        )
      unlinkSync(join(this.project.journal, 'operation'))
      return { acknowledged: id, replayed: false }
    } finally {
      unlock()
    }
  }
}
