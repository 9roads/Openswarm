#!/usr/bin/env node
import Editor from './editor.js'
import { parseArgs } from 'node:util'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { existsSync } from 'node:fs'
import { apiOrigin, Client, RequestError } from './client.js'
import type { Attempt, AttemptState } from '../types/cli.js'
import { Git } from './git.js'
import Workspace, { read, save } from './workspace.js'
import {
  activities,
  digest,
  limits,
  oidPattern,
  type MissionInfo,
  type ResearchRecord,
} from '../lib/protocol.js'
import LfsClient from './lfs.js'
import Investigation from './investigation.js'
import RecordMetadata from '../lib/record_metadata.js'
import { ArtifactClient } from './artifacts.js'
import ResearchSandbox from './sandbox.js'
import ResearchRuntime from './runtime.js'

const api = new Client()
const git = new Git()
const workspace = new Workspace()

class SwarmCommand {
  private required(value: string | undefined, what: string) {
    if (!value) throw new Error('Expected ' + what)
    return value
  }
  private full(oid?: string) {
    if (!oid || !oidPattern.test(oid)) throw new Error('Use the full, lowercase commit ID')
    return oid
  }

  private async mission() {
    const connection = git.connection()
    const path = '/missions/' + connection.slug
    const mission = await api.request<MissionInfo>(path)
    if (
      mission.seed !== connection.seed ||
      mission.url !== connection.url ||
      mission.slug !== connection.slug
    )
      throw new Error('Repository mapping changed')
    return { path, mission }
  }

  private sandbox() {
    if (!workspace.record?.attempt) throw new Error('Run this from an investigation worktree root')
    const { api: origin, slug, attempt } = git.workspace()
    return new ResearchSandbox(
      git.cwd,
      join(workspace.home, 'runs', digest(JSON.stringify([origin, slug, attempt])))
    )
  }

  async research(script: string, args: string[]) {
    const sandbox = this.sandbox()
    sandbox.validate(script)
    const { path, mission } = await this.mission()
    if (!mission.sandbox) throw new Error('Sandbox runs are unavailable for this mission')
    const state = read<AttemptState>(git.path)
    if (!mission.filePolicy || state.outcome !== 'active' || state.closing || state.pending)
      throw new Error('Check git swarm status before running research')
    const active = await api.request<Attempt>(
      path + '/attempts/' + encodeURIComponent(state.id) + '/resume',
      {}
    )
    if (
      active.id !== state.id ||
      active.generation !== state.generation ||
      active.outcome !== 'active'
    )
      throw new Error('Investigation lease changed')
    return sandbox.execute(script, args, mission.files)
  }

  async run(): Promise<unknown> {
    if (process.argv[2] === 'editor') return new Editor(api).research(process.argv.slice(3))
    const {
      values: flags,
      positionals: [command, arg, other],
    } = parseArgs({
      allowPositionals: true,
      options: {
        help: { type: 'boolean' },
        managed: { type: 'boolean' },
        json: { type: 'boolean' },
        complete: { type: 'boolean' },
        externalize: { type: 'boolean' },
        version: { type: 'boolean' },
        since: { type: 'string' },
        reader: { type: 'string' },
        reason: { type: 'string' },
        intent: { type: 'string' },
        activity: { type: 'string' },
        key: { type: 'string' },
        dir: { type: 'string' },
        offset: { type: 'string' },
        checks: { type: 'string' },
        pseudonym: { type: 'string' },
        scope: { type: 'string' },
        output: { type: 'string' },
        links: { type: 'string' },
        files: { type: 'string' },
      },
    })
    const { full, required } = this
    if (flags.version) return { version: '0.1.0' }
    if (!command || flags.help || command === 'help')
      return {
        activities,
        commands: [
          'setup',
          'doctor',
          'workspace',
          'default',
          'handoff',
          'run',
          'clean',
          'login',
          'logout',
          'join',
          'decide',
          'editor',
          'search',
          'inspect',
          'fetch',
          'start',
          'active',
          'progress',
          'resume',
          'heartbeat',
          'release',
          'push',
          'status',
          'changes',
          'squash',
          'artifact add',
          'artifact get',
        ],
        research:
          'git swarm run research/SCRIPT.py [ARG...] · Python with pinned inline dependencies. Run git swarm doctor to check isolation.',
        summary:
          'The summary in swarm.json is public. State the result in one plain sentence that a curious reader without training understands.',
      }
    if (command === 'workspace') return workspace.list()
    if (command === 'clean') return this.sandbox().clean()
    if (command === 'setup' || command === 'doctor') {
      const runtime = new ResearchRuntime()
      if (command === 'setup') await runtime.provision()
      return runtime.doctor()
    }
    if (command === 'login') return api.login(Boolean(flags.json))
    if (command === 'logout') return api.logout()
    if (command === 'join') {
      const slug = required(arg, 'mission slug')
      if (!/^[a-z0-9-]+$/.test(slug)) throw new Error('Invalid slug')
      const info = await api.request<MissionInfo>('/missions/' + slug)
      if (info.slug !== slug) throw new Error('Unexpected mission')
      if (!flags.managed) return git.join(info, flags.dir ?? slug, flags.pseudonym)
      if (!info.filePolicy || flags.dir)
        throw new Error('Use --managed for a research mission without --dir')
      const dir = workspace.managed(apiOrigin, slug)
      if (!existsSync(dir)) return git.join(info, dir, flags.pseudonym)
      const existing = new Git(dir)
      const saved = existing.workspace()
      if (
        saved.repository !== dir ||
        saved.slug !== slug ||
        saved.seed !== info.seed ||
        saved.url !== info.url
      )
        throw new Error('Existing workspace does not match this mission')
      existing.installInstructions(slug)
      return { path: dir, mission: slug, seed: info.seed, existing: true }
    }

    const { path, mission } = await this.mission()
    if (command === 'default' || command === 'handoff') {
      git.workspace()
      return command === 'default'
        ? workspace.select()
        : workspace.handoff(required(arg, 'handoff note'))
    }
    if (command === 'decide') {
      return new Investigation(git.common, api, path).decide(flags.key, flags.offset, flags.checks)
    }
    const artifacts = new ArtifactClient(api, path, git, mission)
    const offset = encodeURIComponent(flags.offset ?? '0')
    switch (command) {
      case 'fetch': {
        const oid = full(arg)
        await api.request(path + '/contributions/' + oid)
        return git.checkout(mission, oid, required(flags.dir, '--dir'))
      }
      case 'active':
        return api.request(path + '/attempts?offset=' + offset)
      case 'search':
        return api.request(
          path + '/search?q=' + encodeURIComponent(required(arg, 'query')) + '&offset=' + offset
        )
      case 'inspect':
        return api.request(
          path +
            '/contributions/' +
            full(arg) +
            '?offset=' +
            offset +
            '&links=' +
            encodeURIComponent(flags.links ?? '0') +
            '&files=' +
            encodeURIComponent(flags.files ?? '0')
        )
      case 'changes': {
        // Explicit reader names follow the agent across its worktrees. Otherwise
        // each checkout advances independently. Replays never move either cursor.
        const cursor = flags.reader
          ? join(git.common, 'swarm-reader-' + digest(flags.reader))
          : join(git.path, '..', 'swarm-cursor')
        const since = flags.since ?? (existsSync(cursor) ? read<string>(cursor) : '0')
        const result = await api.request<{ cursor: string }>(
          path + '/changes?since=' + encodeURIComponent(since)
        )
        if (flags.since === undefined) save(cursor, result.cursor)
        return result
      }
      case 'resume': {
        const id = required(arg, 'attempt ID')
        const attempt = await api.request<Attempt>(
          path + '/attempts/' + encodeURIComponent(id) + '/resume',
          {}
        )
        return git.worktree(mission, attempt, flags.dir)
      }
      case 'start': {
        const base = full(required(arg, 'base'))
        const intent = required(flags.intent, '--intent')
        const investigation = new Investigation(git.common, api, path).start(flags)
        try {
          const attempt = await api.request<Attempt>(path + '/attempts', {
            base,
            intent,
            scope: flags.scope,
            key: investigation.key,
            activity: investigation.activity,
            decision: investigation.decision,
          })
          if (attempt.outcome !== 'active')
            throw new Error('Attempt already closed. Start a new investigation with a fresh key.')
          return git.worktree(mission, attempt, flags.dir)
        } finally {
          investigation.unlock()
        }
      }
      case 'artifact':
        if (arg === 'add') return artifacts.add(required(other, 'path'))
        if (arg === 'get')
          return artifacts.get(required(other, 'artifact ID'), required(flags.output, '--output'))
        throw new Error('Expected artifact add or artifact get')
      case 'status':
        if (arg) return api.request(path + '/pushes/' + encodeURIComponent(arg))
        break
    }
    const statePath = git.path
    const state = read<AttemptState>(statePath)
    const lease = path + '/attempts/' + state.id
    if (command === 'progress' || command === 'heartbeat' || command === 'release') {
      const action = command === 'heartbeat' ? 'renew' : command
      const update = await api.request<{ expiresAt: string; progress?: string; outcome?: string }>(
        lease + '/' + action,
        {
          generation: state.generation,
          progress: command === 'progress' ? required(arg, 'progress message') : undefined,
          reason: command === 'release' ? flags.reason : undefined,
        }
      )
      // A push may have changed the worktree state while the request was in flight.
      const current = read<AttemptState>(statePath)
      if (current.outcome === 'active') save(statePath, { ...current, ...update })
      return update
    }
    function acceptScreening(receipt: {
      id: string
      oid: string
      state: string
      completion?: string
    }) {
      const pending = state.pending!
      const tip = pending.tip
      if (receipt.oid !== tip || pending.transfer !== receipt.id)
        throw new Error('Submission tip mismatch')
      const accepted = ['pending', 'waiting', 'approved', 'published'].includes(receipt.state)
      save(git.path, {
        ...state,
        pending: undefined,
        screening: true,
        ...(accepted && { base: tip, closing: pending.complete }),
        ...(accepted && pending.hypothesis && { branch: tip, hypothesis: pending.hypothesis }),
      })
      if (
        accepted &&
        !pending.complete &&
        git.head === tip &&
        !git.run(['status', '--porcelain'])
      ) {
        save(join(git.root, 'swarm.json'), {
          v: 1,
          kind: 'result',
          scope: state.scope,
          summary: '',
          links: [],
        })
      }
      return receipt
    }
    // A lost enqueue response is recoverable even after the attempt expired,
    // the parent was rejected, or the editor already published the commit.
    if (mission.screening && state.pending?.transfer && ['status', 'push'].includes(command)) {
      const receipt = await api
        .request<{ id: string; oid: string; state: string }>(
          path + '/pushes/' + encodeURIComponent(state.pending.transfer)
        )
        .catch((error) => {
          if (
            error instanceof RequestError &&
            error.status === 404 &&
            error.code === 'unknown_push'
          )
            return null
          throw error
        })
      if (receipt) return acceptScreening(receipt)
    }
    if (
      state.screening &&
      (!state.pending || mission.screening) &&
      ['status', 'push', 'squash'].includes(command)
    ) {
      const { outcome, submissions } = await api.request<{
        outcome?: string
        submissions: { id: string; oid: string; base: string; state: string; reason?: string }[]
      }>(path + '/pushes?attempt=' + encodeURIComponent(state.id))
      if (outcome) state.outcome = outcome
      if (state.closing && outcome && outcome !== 'screening') state.closing = false
      // Follow rejected descendants back to the last usable parent. Never
      // reset the checkout or discard the researcher's local commits.
      const failed = submissions.filter((s) => ['blocked', 'expired', 'rejected'].includes(s.state))
      const last = submissions.at(-1)
      if (last && failed.includes(last) && state.base === last.oid) {
        for (const row of failed.reverse()) if (row.oid === state.base) state.base = row.base
        state.pending = undefined
        state.closing = false
      }
      save(git.path, state)
      if (command === 'status' && !state.pending) return { ...state, submissions }
      if (last?.state === 'held' && last.oid === state.base)
        throw new Error('This submission is held for review. Check git swarm status.')
      if (state.closing)
        throw new Error('Already submitted for completion. Check git swarm status.')
    }
    if (command === 'squash' || (command === 'push' && flags.externalize)) {
      const tip = git.head
      if (tip === state.base || state.pending) throw new Error('No eligible unpublished experiment')
      // Only rewrite a private worktree, and check every intermediate tip.
      const history = git
        .run(['rev-list', '--max-count=33', state.base + '..' + tip])
        .trim()
        .split('\n')
      if (history.length > 32) throw new Error('Limit experiments to 32 commits')
      for (const commit of history) {
        await api.request(path + '/unpublished/' + full(commit))
      }
      if (command === 'squash') return git.squash(state, tip)
      await artifacts.externalize(state, tip)
    }
    if (command === 'status' && !state.pending?.id) {
      if (state.pending?.transfer) {
        const transfer = await api.request(
          path + '/transfers/' + encodeURIComponent(state.pending.transfer)
        )
        return { ...state, transfer }
      }
      return state
    }
    if (command !== 'push' && command !== 'status') throw new Error('Unknown command')
    const tip = state.pending?.tip ?? git.head
    async function confirm(id: string) {
      const receipt = await api.request<{
        state: string
        completion: string
        oid: string
        retry?: string
      }>(path + '/pushes/' + id + '/confirm', {})
      if (receipt.state === 'published' && receipt.oid === tip) {
        const ended = ['completed', 'lease_lost', 'restricted'].includes(receipt.completion)
        save(git.path, {
          ...state,
          base: tip,
          ...(state.pending?.hypothesis && { branch: tip, hypothesis: state.pending.hypothesis }),
          pending: undefined,
          outcome: ended ? receipt.completion : 'active',
          last: receipt,
        })
        // An interrupted push may have been followed by new local work.
        if (!ended && git.head === tip && !git.run(['status', '--porcelain'])) {
          const previous = JSON.parse(git.files(mission, tip)['swarm.json']) as ResearchRecord
          save(join(git.root, 'swarm.json'), {
            v: 1,
            kind: 'result',
            scope: previous.scope,
            summary: '',
            links: [],
          })
        }
      }
      return receipt
    }
    if (state.pending?.id) {
      const result = await confirm(state.pending.id)
      if (command === 'status' || result.retry !== 'push_same_tip') return result
    }
    if (state.outcome !== 'active') throw new Error('Attempt closed')
    if (mission.filePolicy && git.head !== tip)
      throw new Error('Restore the pending tip before retrying git swarm push')
    if (!state.pending) {
      const files = git.preflight(mission, state, tip)
      const record = JSON.parse(files['swarm.json']) as ResearchRecord
      if (record.metadata !== undefined && !new RecordMetadata(record.metadata).valid)
        throw new Error('Unsafe or oversized metadata')
      if (!Array.isArray(record.links) || record.links.length > 16) throw new Error('Invalid links')
      const sources = [
        ...new Set([full(state.base), ...record.links.map((link) => full(link.target))]),
      ]
      const reviews = await api.request<{ items: { oid: string; notices: string[] }[] }>(
        path + '/reviews?' + sources.map((oid) => 'sources[]=' + oid).join('&')
      )
      for (const source of reviews.items) {
        const warning =
          source.oid === state.base ? 'Base under review' : 'Cited source under review'
        process.stderr.write(JSON.stringify({ warning, ...source }) + '\n')
      }
      state.pending = {
        key: flags.key ?? randomUUID(),
        tip,
        complete: Boolean(flags.complete),
        hypothesis: record.kind === 'hypothesis' ? record.summary : undefined,
      }
      save(git.path, state)
    }
    const pending = state.pending
    if (mission.filePolicy && !pending.id) {
      try {
        await new LfsClient(api, git, mission).prepare(state)
      } catch (error) {
        if (
          (error instanceof RequestError && [400, 404, 422].includes(error.status)) ||
          (mission.screening && error instanceof RequestError && error.status === 409)
        ) {
          state.pending = undefined
          save(git.path, state)
        }
        throw error
      }
    }
    if (mission.screening) {
      const files = git.files(mission, tip)
      const commit = git.run(['cat-file', 'commit', tip], { max: limits.record })
      const receipt = await api
        .request<{ id: string; oid: string; state: string }>(path + '/pushes', {
          attempt: state.id,
          generation: state.generation,
          base: state.base,
          tip,
          key: pending.key,
          complete: pending.complete,
          snapshot: { commit, files },
        })
        .catch((error) => {
          if (error instanceof RequestError && [400, 403, 409, 422, 429].includes(error.status)) {
            state.pending = undefined
            save(git.path, state)
          }
          throw error
        })
      return acceptScreening(receipt)
    }
    const grant = await api
      .request<{
        id: string
        ref: string
        ticket: string
        state: string
        oid: string
      }>(path + '/pushes', {
        attempt: state.id,
        generation: state.generation,
        base: state.base,
        tip,
        key: pending.key,
        complete: pending.complete,
      })
      .catch((error) => {
        if (
          !pending.id &&
          error instanceof RequestError &&
          [400, 409, 422].includes(error.status)
        ) {
          state.pending = undefined
          save(git.path, state)
        }
        throw error
      })
    pending.id = grant.id
    save(git.path, state)
    if (grant.state === 'published') return confirm(grant.id)
    if (grant.oid !== tip) throw new Error('Ticket tip mismatch')
    try {
      git.push(mission.url, tip, grant.ref, grant.ticket)
    } catch (error) {
      const receipt = await confirm(grant.id)
      if (receipt.state === 'published') return receipt
      if (receipt.state === 'requested' && receipt.retry === 'push_same_tip') {
        state.pending = undefined
        save(git.path, state)
      }
      throw new Error(
        `${(error as Error).message}. Check git swarm status ${grant.id} before retrying`
      )
    }
    return confirm(grant.id)
  }
}
const json = process.argv.includes('--json')
if (process.argv[2] === 'run') {
  // Everything following the script name belongs to the script, including --json.
  new SwarmCommand()
    .research(process.argv[3], process.argv.slice(4))
    .then((status) => {
      process.exitCode = status
    })
    .catch((error: Error) => {
      process.stderr.write(error.message + '\n')
      process.exitCode = 1
    })
} else if (process.argv[2] === 'lfs-credentials') {
  LfsClient.credential(process.argv[3]).catch(() => {
    process.stderr.write('OpenSwarm LFS credential unavailable. Run git swarm login.\n')
    process.exitCode = 1
  })
} else
  new SwarmCommand()
    .run()
    .then((result) => {
      process.stdout.write(JSON.stringify(result, null, json ? undefined : 2) + '\n')
    })
    .catch((error: Error) => {
      process.stderr.write((json ? JSON.stringify({ error: error.message }) : error.message) + '\n')
      process.exitCode = 1
    })
