import { randomUUID } from 'node:crypto'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { isDeepStrictEqual } from 'node:util'
import { agentName, digest, oidPattern } from '../lib/protocol.js'
import ResearchTree from '../lib/research_tree.js'
import type { MissionInfo, ParticipantIdentity } from '../types/protocol.js'
import type { Attempt, AttemptState, WorkspaceRecord, Operation } from '../types/cli.js'

export const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/
export const hash = /^[a-f0-9]{64}$/
export const slug = /^[a-z0-9][a-z0-9-]{0,95}$/

// This directory is unrelated to the caller's current directory. Never use a
// Git configuration file or a guest-supplied path to locate credentials or state.
export const stateHome = join(realpathSync(homedir()), '.local', 'state', 'openswarm')

export class State {
  static privateDirectory(path: string) {
    // Resolve the nearest existing parent *before* following it to create
    // descendants. A hidden symlink must not cause writes elsewhere.
    let parent = path
    while (!lstatSync(parent, { throwIfNoEntry: false })) {
      const ancestor = dirname(parent)
      if (ancestor === parent) throw new Error('Invalid OpenSwarm state directory')
      parent = ancestor
    }
    if (realpathSync(parent) !== parent)
      throw new Error('Expected a private OpenSwarm state directory owned by this user')
    mkdirSync(path, { mode: 0o700, recursive: true })
    const stat = lstatSync(path)
    if (
      !stat.isDirectory() ||
      stat.uid !== process.getuid?.() ||
      (stat.mode & 0o077) !== 0 ||
      realpathSync(path) !== path
    )
      throw new Error('Expected a private OpenSwarm state directory owned by this user')
    return path
  }

  static save(path: string, value: unknown) {
    const temp = path + '.' + randomUUID()
    try {
      writeFileSync(temp, JSON.stringify(value) + '\n', { mode: 0o600, flag: 'wx', flush: true })
      renameSync(temp, path)
    } finally {
      if (existsSync(temp)) unlinkSync(temp)
    }
  }

  static read<T>(path: string): T {
    const stat = lstatSync(path, { throwIfNoEntry: false })
    if (
      !stat?.isFile() ||
      stat.size > 8 * 1024 * 1024 ||
      stat.nlink !== 1 ||
      stat.uid !== process.getuid?.() ||
      (stat.mode & 0o077) !== 0
    )
      throw new Error('Missing or unsafe private OpenSwarm state')
    return JSON.parse(readFileSync(path, 'utf8'))
  }
}
export class LockBusy extends Error {
  constructor() {
    super('Workspace or investigation checkout in progress. Retry after it finishes.')
  }
}

export default class Workspace {
  readonly directory: string
  readonly #preference: string
  constructor(
    readonly api: string,
    readonly identity: ParticipantIdentity,
    readonly stateRoot = stateHome,
    readonly profile?: string
  ) {
    State.privateDirectory(stateRoot)
    this.directory = State.privateDirectory(join(stateRoot, 'workspaces'))
    const key = [api, identity.owner]
    if (profile !== undefined) key.push(profile)
    this.#preference = join(stateRoot, 'default-' + digest(JSON.stringify(key)))
  }
  // The target always contains an owner marker while a checkout is running.
  // POSIX rename cannot replace a nonempty directory, even across processes.
  static lockCheckout(path: string) {
    const token = process.pid + '-' + randomUUID()
    const draft = mkdtempSync(path + '.')
    const clear = (dir: string, file: string) => {
      // Only remove the unique marker we observed. If a new holder won
      // the race, its nonempty directory cannot be replaced or removed.
      try {
        unlinkSync(join(dir, file))
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return
      }
      try {
        rmdirSync(dir)
      } catch {}
    }
    try {
      writeFileSync(join(draft, token), '', { mode: 0o600 })
      if (existsSync(path)) {
        const owner = readdirSync(path)[0]
        if (owner && /^[1-9][0-9]*-[0-9a-f-]{36}$/.test(owner)) {
          try {
            process.kill(Number.parseInt(owner, 10), 0)
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ESRCH') clear(path, owner)
          }
        }
      }
      renameSync(draft, path)
    } catch (error) {
      clear(draft, token)
      const code = (error as NodeJS.ErrnoException).code
      if (code !== 'EEXIST' && code !== 'ENOTEMPTY' && code !== 'ENOENT') throw error
      throw new LockBusy()
    }
    return () => clear(path, token)
  }

  static async reserve(path: string, waitMs = 15000) {
    const until = performance.now() + waitMs
    for (;;) {
      try {
        return this.lockCheckout(path)
      } catch (error) {
        if (!(error instanceof LockBusy) || performance.now() >= until) throw error
        await delay(80)
      }
    }
  }

  // The account owns one mission disk across agents and device renewals.
  static id(api: string, owner: string, mission: string) {
    return digest(JSON.stringify([api, owner, mission]))
  }

  id(mission: string) {
    return Workspace.id(this.api, this.identity.owner, mission)
  }

  static all(stateRoot = stateHome) {
    const root = join(stateRoot, 'workspaces')
    if (!existsSync(root)) return []
    return readdirSync(State.privateDirectory(root))
      .filter((id) => hash.test(id))
      .flatMap((id) => {
        const dir = State.privateDirectory(join(root, id))
        const file = join(dir, 'registration')
        if (!existsSync(file)) return []
        const record = State.read<WorkspaceRecord>(file)
        const { api, owner, slug: mission, name } = record
        if (
          record.id !== id ||
          id !== Workspace.id(api, owner, mission) ||
          !uuid.test(owner) ||
          !slug.test(mission) ||
          !/^os-[a-f0-9]{24}$/.test(name)
        )
          throw new Error('Invalid local VM registration')
        return [record]
      })
  }

  get records() {
    return Workspace.all(this.stateRoot).filter((row) => {
      if (row.api !== this.api || row.owner !== this.identity.owner) return false
      const { journal } = this.#project(row)
      if (!existsSync(journal)) return false
      State.privateDirectory(journal)
      return true
    })
  }

  #project(row: WorkspaceRecord) {
    return new MissionWorkspace(row, this.identity.agent, this.stateRoot, this.profile)
  }

  setDefault(record: WorkspaceRecord) {
    // The slug and workspace ID are reused after removal. The random VM name
    // belongs to exactly one registration, even when a mission is rejoined.
    State.save(this.#preference, record.name)
  }

  #selected(rows: WorkspaceRecord[]) {
    if (!existsSync(this.#preference)) return null
    const name = State.read<string>(this.#preference)
    return rows.find((row) => row.name === name)?.slug ?? null
  }

  static policy(info: MissionInfo) {
    if (
      !slug.test(info.slug) ||
      !oidPattern.test(info.instructions) ||
      !info.guest ||
      (info.filePolicy && !ResearchTree.accepts(info.filePolicy))
    )
      throw new Error('Unsupported mission identity, guest or file policy')
    return digest(
      JSON.stringify([
        info.repo,
        info.files,
        info.filePolicy,
        info.artifactPath,
        info.storage?.origin,
        info.storage?.bucket,
        Boolean(info.screening),
      ])
    )
  }

  // Persist the randomly named creation intent before contacting the SDK.
  // Recovery may reattach that exact name and label, never a replacement disk.
  register(info: MissionInfo) {
    const policy = Workspace.policy(info)
    const {
      api,
      identity: { owner },
    } = this
    const id = this.id(info.slug)
    const dir = State.privateDirectory(join(this.directory, id))
    const path = join(dir, 'registration')
    if (!existsSync(path)) {
      const row: WorkspaceRecord = {
        api,
        owner,
        id,
        policy,
        name: 'os-' + digest(randomUUID()).slice(0, 24),
        slug: info.slug,
        url: info.url,
        joined: false,
      }
      State.save(path, row)
    }
    State.privateDirectory(MissionWorkspace.journalPath(dir, this.profile))
    const workspace = this.resolve(info.slug)
    workspace.check(info)
    return workspace
  }

  resolve(mission?: string, attempt?: string, allowNew = false) {
    const rows = this.records
    if (attempt && !uuid.test(attempt)) throw new Error('Expected a full attempt ID')
    const matches = attempt ? rows.filter((r) => existsSync(this.#project(r).path(attempt))) : []
    if (matches.length > 1 || (mission && matches.some((r) => r.slug !== mission)))
      throw new Error('Conflicting mission and attempt selectors')
    if (attempt && !allowNew && !matches.length)
      throw new Error('Unknown local attempt. Use openswarm resume ID.')
    const selected =
      mission ??
      matches[0]?.slug ??
      this.#selected(rows) ??
      (rows.length === 1 ? rows[0].slug : undefined)
    const record = rows.find((r) => r.slug === selected)
    if (!record) throw new Error('Specify --mission SLUG or join the mission first')
    return this.#project(record)
  }

  list() {
    const rows = this.records
    return {
      default: this.#selected(rows),
      workspaces: rows.map((row) => {
        const project = this.#project(row)
        return {
          id: row.id,
          slug: row.slug,
          joined: project.joined,
          attempts: project
            .attempts()
            .map(({ id, base, outcome, ready, expiresAt, scope, agent, pending }) => ({
              id,
              base,
              outcome,
              ready,
              expiresAt,
              scope,
              activeAgent: agent === this.identity.agent,
              path: '/work/attempts/' + id,
              pending: Boolean(pending),
              handoff: project.handoff(id),
            })),
        }
      }),
    }
  }
}

export class MissionWorkspace {
  readonly directory: string
  readonly journal: string
  constructor(
    readonly record: WorkspaceRecord,
    readonly agent: string,
    readonly stateRoot = stateHome,
    readonly profile?: string
  ) {
    this.directory = join(stateRoot, 'workspaces', record.id)
    this.journal = MissionWorkspace.journalPath(this.directory, profile)
  }

  static journalPath(directory: string, profile?: string) {
    if (profile === undefined) return directory
    if (typeof profile !== 'string' || !agentName.test(profile))
      throw new Error('Invalid agent name')
    return join(directory, 'agent-' + profile)
  }

  // Destructive operations must inspect the unnamed agent and every named
  // journal, including agents whose device has since been disconnected.
  members() {
    const profiles = readdirSync(this.directory).filter((entry) => entry.startsWith('agent-'))
    return [undefined, ...profiles.map((entry) => entry.slice(6))].map((profile) => {
      const member = new MissionWorkspace(this.record, this.agent, this.stateRoot, profile)
      State.privateDirectory(member.journal)
      return member
    })
  }

  currentRegistration() {
    const current = State.read<WorkspaceRecord>(join(this.directory, 'registration'))
    // Completing a pending join is the only allowed change to this record.
    if (
      typeof current.joined !== 'boolean' ||
      (this.record.joined && !current.joined) ||
      !isDeepStrictEqual({ ...this.record, joined: current.joined }, current)
    )
      throw new Error('VM identity changed. The original workspace will not be replaced.')
    return current
  }

  get joined() {
    if (!this.record.joined || !this.profile) return this.record.joined
    // An empty journal can survive a failed or interrupted first join. The
    // shared disk alone cannot establish that this profile passed its checks.
    const file = join(this.journal, 'joined')
    return existsSync(file) && State.read<string>(file) === this.record.name
  }

  completeJoin() {
    const current = this.currentRegistration()
    if (!current.joined)
      State.save(join(this.directory, 'registration'), { ...current, joined: true })
    this.record.joined = true
    if (this.profile && !this.joined) State.save(join(this.journal, 'joined'), current.name)
  }

  // Host-only requests can outlive a disk. Serialize just the journal
  // commit with registration and removal, never the network round trip.
  async withRegistration<T>(commit: () => T) {
    const release = await Workspace.reserve(join(this.stateRoot, 'register-' + this.record.id))
    try {
      this.currentRegistration()
      return commit()
    } finally {
      release()
    }
  }

  check(info: MissionInfo) {
    const row = this.currentRegistration()
    if (info.slug !== row.slug || info.url !== row.url || Workspace.policy(info) !== row.policy)
      throw new Error('Repository, policy or workspace changed. Check openswarm workspace.')
  }

  get vm() {
    return join(this.directory, 'vm')
  }

  path(id: string) {
    if (!uuid.test(id)) throw new Error('Expected a full attempt ID')
    return join(this.journal, 'attempt-' + id)
  }

  state(id: string) {
    const row = State.read<AttemptState>(this.path(id))
    if (
      id !== row.id ||
      row.workspace !== this.record.id ||
      !uuid.test(row.agent) ||
      !Number.isSafeInteger(row.generation) ||
      (row.base !== null && !oidPattern.test(row.base))
    )
      throw new Error('Attempt registration changed')
    const lease = this.path(id) + '.lease'
    if (existsSync(lease)) {
      const { expiresAt, progress } = State.read<Pick<Attempt, 'expiresAt' | 'progress'>>(lease)
      row.expiresAt = expiresAt
      row.progress = progress
    }
    return row
  }

  attemptIds() {
    return readdirSync(this.journal)
      .filter((file) => file.startsWith('attempt-') && uuid.test(file.slice(8)))
      .map((file) => file.slice(8))
  }

  attempts() {
    return this.attemptIds().map((id) => this.state(id))
  }

  choose(id?: string) {
    if (!id) {
      const attempts = this.attempts().filter((r) => r.agent === this.agent)
      if (attempts.length !== 1)
        throw new Error(
          'Select --attempt ID. Available attempts: ' +
            (attempts.map((a) => a.id).join(', ') || 'none')
        )
      id = attempts[0].id
    }
    const state = this.state(id)
    if (state.agent !== this.agent)
      throw new Error('This lease belongs to another device. No attempt was transferred.')
    return state
  }

  handoff(id: string, note?: string) {
    const path = this.path(id) + '.note'
    if (note !== undefined) {
      if (!note.trim() || note.length > 2000) throw new Error('Use a short handoff note')
      State.save(path, note)
    }
    return existsSync(path) ? State.read<string>(path) : undefined
  }

  get operation() {
    const path = join(this.journal, 'operation')
    return existsSync(path) ? State.read<Operation>(path) : undefined
  }
}
