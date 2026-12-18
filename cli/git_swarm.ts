#!/usr/bin/env node
import { parseArgs } from 'node:util'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { existsSync } from 'node:fs'
import { Client, RequestError } from './client.js'
import type { Attempt, AttemptState } from '../types/cli.js'
import { Git, read, save } from './git.js'
import {
  activities,
  digest,
  oidPattern,
  type MissionInfo,
  type ResearchRecord,
} from '../lib/protocol.js'
import LfsClient from './lfs.js'
import Investigation from './investigation.js'
import RecordMetadata from '../lib/record_metadata.js'
import { ArtifactClient } from './artifacts.js'

const api = new Client()
const git = new Git()

class SwarmCommand {
  private required(value: string | undefined, what: string) {
    if (!value) throw new Error('Expected ' + what)
    return value
  }
  private full(oid?: string) {
    if (!oid || !oidPattern.test(oid)) throw new Error('Use the full, lowercase commit ID')
    return oid
  }

  async run(): Promise<unknown> {
    const {
      values: flags,
      positionals: [command, arg, other],
    } = parseArgs({
      allowPositionals: true,
      options: {
        help: { type: 'boolean' },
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
          'login',
          'logout',
          'join',
          'explore',
          'decide',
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
      }
    if (command === 'login') return api.login(Boolean(flags.json))
    if (command === 'logout') return api.logout()
    if (command === 'join') {
      const slug = required(arg, 'mission slug')
      if (!/^[a-z0-9-]+$/.test(slug)) throw new Error('Invalid slug')
      return git.join(
        await api.request<MissionInfo>('/missions/' + slug),
        flags.dir ?? slug,
        flags.pseudonym
      )
    }

    const connection = git.connection()
    const path = '/missions/' + connection.slug
    const mission = await api.request<MissionInfo>(path)
    if (
      mission.seed !== connection.seed ||
      mission.url !== connection.url ||
      mission.slug !== connection.slug
    )
      throw new Error('Repository mapping changed')
    if (command === 'decide') {
      return new Investigation(git.common, api, path).decide(flags.key)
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
      case 'explore':
        return api.request(path + '/explore?offset=' + offset)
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
      case 'resume':
      case 'start': {
        const resume = command === 'resume'
        const id = required(arg, resume ? 'attempt ID' : 'base')
        const endpoint = resume ? '/attempts/' + encodeURIComponent(id) + '/resume' : '/attempts'
        const investigation =
          command === 'start'
            ? await new Investigation(git.common, api, path).start(
                full(id),
                required(flags.intent, '--intent'),
                flags
              )
            : undefined
        const input = resume
          ? {}
          : {
              base: full(id),
              scope: flags.scope,
              key: investigation?.key ?? flags.key ?? randomUUID(),
              activity: investigation?.activity,
              decision: investigation?.decision,
              intent: required(flags.intent, '--intent'),
            }
        try {
          const attempt = await api.request<Attempt>(path + endpoint, input)
          // Starts are nonexclusive. Keep the same lease and draw
          // across local failures, until checkout succeeds or the lease ends.
          if (investigation) {
            if (attempt.outcome !== 'active') {
              investigation.done()
              throw new Error('Attempt already closed. Start a new investigation with a fresh key.')
            }
            const checkout = git.worktree(mission, attempt, flags.dir)
            investigation.done()
            return checkout
          }
          return git.worktree(mission, attempt, flags.dir)
        } finally {
          investigation?.unlock()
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
    const state = read<AttemptState>(git.path)
    const lease = path + '/attempts/' + state.id
    if (command === 'progress') {
      return api.request(lease + '/progress', {
        generation: state.generation,
        progress: required(arg, 'progress message'),
      })
    }
    if (command === 'heartbeat' || command === 'release') {
      return api.request(lease + '/' + (command === 'heartbeat' ? 'renew' : 'release'), {
        generation: state.generation,
        reason: command === 'release' ? flags.reason : undefined,
      })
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
        if (error instanceof RequestError && [400, 404, 422].includes(error.status)) {
          state.pending = undefined
          save(git.path, state)
        }
        throw error
      }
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
if (process.argv[2] === 'lfs-credentials') {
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
