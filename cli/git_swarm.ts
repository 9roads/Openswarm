#!/usr/bin/env node
import { parseArgs } from 'node:util'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { existsSync } from 'node:fs'
import { Client, RequestError } from './client.js'
import type { Attempt, AttemptState } from '../types/cli.js'
import { Git, read, save } from './git.js'
import { oidPattern, type MissionInfo, type ResearchRecord } from '../lib/protocol.js'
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
        intent: { type: 'string' },
        key: { type: 'string' },
        dir: { type: 'string' },
        offset: { type: 'string' },
        pseudonym: { type: 'string' },
        scope: { type: 'string' },
        origin: { type: 'string' },
        inputs: { type: 'string' },
        output: { type: 'string' },
        rule: { type: 'string' },
        slots: { type: 'string' },
        goal: { type: 'string' },
        links: { type: 'string' },
      },
    })
    const { full, required } = this
    if (flags.version) return { version: '0.1.0' }
    if (!command || flags.help || command === 'help')
      return {
        commands: [
          'login',
          'logout',
          'join',
          'explore',
          'search',
          'inspect',
          'start',
          'task create',
          'claim',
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
    const artifacts = new ArtifactClient(api, path, git, mission)
    const offset = encodeURIComponent(flags.offset ?? '0')
    switch (command) {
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
            encodeURIComponent(flags.links ?? '0')
        )
      case 'changes': {
        const cursor = join(git.common, 'swarm-cursor')
        const since = flags.since ?? (existsSync(cursor) ? read<string>(cursor) : '0')
        const result = await api.request<{ cursor: string }>(
          path + '/changes?since=' + encodeURIComponent(since)
        )
        save(cursor, result.cursor)
        return result
      }
      case 'task': {
        if (arg !== 'create') throw new Error('Expected task create')
        return api.request(path + '/tasks', {
          origin: full(flags.origin),
          scope: flags.scope ?? mission.scopes[0],
          inputs: flags.inputs?.split(',').map((id) => full(id)) ?? [],
          output: required(flags.output, '--output'),
          goal: required(flags.goal ?? other, '--goal'),
          rule: flags.rule ?? 'pass',
          slots: Number(flags.slots ?? 1),
        })
      }
      case 'resume':
      case 'claim':
      case 'start': {
        const claim = command === 'claim'
        const resume = command === 'resume'
        const id = required(arg, resume ? 'attempt ID' : claim ? 'task ID' : 'base')
        const endpoint = resume
          ? '/attempts/' + encodeURIComponent(id) + '/resume'
          : claim
            ? '/tasks/' + encodeURIComponent(id) + '/claims'
            : '/attempts'
        const input = resume
          ? {}
          : {
              base: claim ? undefined : full(id),
              key: flags.key ?? randomUUID(),
              intent: required(flags.intent, '--intent'),
            }
        const attempt = await api.request<Attempt>(path + endpoint, input)
        try {
          return git.worktree(mission, attempt, flags.dir)
        } catch (error) {
          if (!attempt.replayed)
            await api.request(path + '/attempts/' + attempt.id + '/release', {
              generation: attempt.generation,
            })
          throw error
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
    if (command === 'heartbeat' || command === 'release') {
      return api.request(lease + '/' + (command === 'heartbeat' ? 'renew' : 'release'), {
        generation: state.generation,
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
    if (command === 'status' && !state.pending?.id) return state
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
    if (!state.pending) {
      git.preflight(mission, state, tip)
      const source = await api.request<{
        disputed: boolean
        needsReview: boolean
        backlinks: unknown[]
      }>(path + '/contributions/' + full(state.base))
      if (source.disputed || source.needsReview)
        process.stderr.write(
          JSON.stringify({ warning: 'Base under review', backlinks: source.backlinks }) + '\n'
        )
      state.pending = { key: flags.key ?? randomUUID(), tip, complete: Boolean(flags.complete) }
      save(git.path, state)
    }
    const pending = state.pending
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
new SwarmCommand()
  .run()
  .then((result) => {
    process.stdout.write(JSON.stringify(result, null, json ? undefined : 2) + '\n')
  })
  .catch((error: Error) => {
    process.stderr.write((json ? JSON.stringify({ error: error.message }) : error.message) + '\n')
    process.exitCode = 1
  })
