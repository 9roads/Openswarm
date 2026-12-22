import { createHmac, randomUUID } from 'node:crypto'
import type { ApiClient } from '@japa/api-client'
import app from '@adonisjs/core/services/app'
import db from '@adonisjs/lucid/services/db'
import limiter from '@adonisjs/limiter/services/main'
import User from '#models/user'
import Mission from '#models/mission'
import swarm from '#config/swarm'
import WalgitService from '#services/git/walgit_service'
import { digest, reference, type ResearchRecord } from '#lib/protocol'
import type { Admission } from '#validators/publication'
import type { GitEvent } from '#validators/git_event'

export const seed = '1'.repeat(40)
export const mosaicSeed = '2'.repeat(40)
export const api = '/api/v1/missions/tracklets'
export const record: ResearchRecord = {
  v: 1,
  kind: 'result',
  scope: 'toy-01',
  summary: 'Alternate detection preserves constant velocity.',
  links: [],
}

// Only the external repository is replaced. Auth, routing, Vine, Lucid
// transactions, the mission checkers, projections and retries are real.
class Repository extends WalgitService {
  refs = new Map<string, string>()
  snapshots = new Map<string, Admission>()
  unavailable = false
  incompleteAt?: string
  afterAuditSnapshot?: (repo: string) => Promise<void>
  gap?: number[]
  events: GitEvent[] = []
  audited = false
  readback?: Record<string, unknown>
  auditPage?: Record<string, unknown>
  paused?: string
  onSnapshot?: () => Promise<void>
  override async request<T>(path: string, input: Record<string, unknown>): Promise<T> {
    if (path === '/_events/notify') {
      const match = String(input.key).match(/^repos\/(test\/[a-z-]+)\/manifest\.pb$/)
      if (!match) throw new Error('Invalid manifest key')
      if (this.paused === match[1]) throw new Error('Simulated bridge outage')
      return [{ repo: match[1], gap: this.gap }] as T
    }
    const prefix = input.repo + '/'
    if (path === '/_swarm/ref') {
      if (this.unavailable) throw new Error('Simulated read timeout')
      const oid = this.refs.get(prefix + input.ref) ?? null
      return { repo: input.repo, ref: input.ref, oid, ...this.readback } as T
    }
    if (path === '/_swarm/audit') {
      this.audited = true
      if (this.unavailable) throw new Error('Simulated read timeout')
      const names = input.check as string[]
      const checked = []
      for (const name of names) {
        if (this.incompleteAt === prefix + name) break
        checked.push({ name, oid: this.refs.get(prefix + name) ?? null })
      }
      const refs = [...this.refs]
        .filter(([key]) => key.startsWith(prefix))
        .map(([key, oid]) => ({ name: key.slice(prefix.length), oid }))
        .filter((r) => r.name > String(input.after))
        .sort((a, b) => a.name.localeCompare(b.name))
        .slice(0, 100)
      const events = this.events.filter((e) => e.repo === input.repo)
      await this.afterAuditSnapshot?.(String(input.repo))
      return {
        repo: input.repo,
        checked,
        events,
        refs,
        through: 20,
        head: 20,
        ...this.auditPage,
      } as T
    }
    if (path === '/_swarm/maintain') return { checkpoint: null } as T
    if (path === '/_swarm/snapshot') {
      const snapshot = this.snapshots.get(prefix + input.tip)
      if (
        !snapshot ||
        (await this.ref(String(input.repo), 'refs/swarm/c/' + input.tip)) !== input.tip
      )
        throw new Error('Missing ref')
      await this.onSnapshot?.()
      return snapshot as T
    }
    throw new Error('Unexpected WalGit operation ' + path)
  }
}

export default class Pilot {
  repo = new Repository()
  constructor(public client: ApiClient) {}

  async setup() {
    const { rows } = await db.rawQuery('select current_database() as db')
    if (!app.inTest || !rows[0].db.endsWith('_test'))
      throw new Error('Refusing to touch development data')
    await limiter.clear(['memory'])
    await db.rawQuery('TRUNCATE users,missions CASCADE')
    for (const [slug, oid, scope] of [
      ['tracklets', seed, 'toy-01'],
      ['mosaic', mosaicSeed, 'diamond'],
    ]) {
      const repo = 'test/' + slug
      await db.table('missions').insert({ slug, repo, seed: oid })
      await db
        .table('contributions')
        .insert({ mission: slug, oid, scope, kind: 'seed', summary: 'Start here' })
      this.repo.refs.set(repo + '/refs/heads/main', oid)
    }
    // Replace external WalGit only. All SQL, permissions and verifiers run here.
    app.container.swap(WalgitService, () => this.repo)
    return () => app.container.restore(WalgitService)
  }

  async user(handle = 'researcher', moderator = false) {
    const [row] = await db
      .table('users')
      .insert({
        full_name: handle,
        email: handle + '@example.invalid',
        password: 'disabled',
        created_at: new Date(),
      })
      .returning('id')
    await db.table('owners').insert({ id: row.id, handle, moderator })
    await db.table('agents').insert({ owner: row.id, name: 'browser' })
    return this.token(row.id, moderator ? ['contribute', 'moderate'] : ['contribute'])
  }

  async token(owner: number, abilities = ['contribute']) {
    const [agent] = await db.table('agents').insert({ owner, name: 'cli' }).returning('id')
    const user = await User.findOrFail(owner)
    const token = await User.accessTokens.create(user, abilities, {
      name: agent.id,
      expiresIn: '1 hour',
    })
    return { owner, agent: agent.id as string, token: token.value!.release() }
  }

  request(path: string, token: string, body?: object) {
    return (body ? this.client.post(path).json(body) : this.client.get(path))
      .bearerToken(token)
      .header('accept', 'application/json')
  }

  internal(path: string, body: object, age = 0, signed: object = body) {
    const time = String(Math.floor(Date.now() / 1000) - age)
    const raw = JSON.stringify(signed)
    const events = path === '/internal/git/events'
    const key = events
      ? swarm.keys.events
      : path === '/internal/reconcile'
        ? swarm.keys.scheduler
        : swarm.keys.admission
    const mac = createHmac('sha256', key)
      .update(events ? raw : [time, path, raw].join('\n'))
      .digest('hex')
    return this.client
      .post(path)
      .header('accept', 'application/json')
      .header('x-swarm-time', time)
      .header(events ? 'x-walgit-signature' : 'x-swarm-signature', events ? 'sha256=' + mac : mac)
      .json(body)
  }

  async attempt(token: string, base = seed, slug = 'tracklets') {
    const res = await this.request('/api/v1/missions/' + slug + '/attempts', token, {
      base,
      key: randomUUID(),
      intent: 'Check an alternative',
    })
    res.assertStatus(200)
    return res.body()
  }

  async grant(
    token: string,
    opts: {
      attempt?: { id: string; generation: number; base: string }
      tip?: string
      key?: string
      complete?: boolean
      slug?: string
    } = {}
  ) {
    const slug = opts.slug ?? 'tracklets'
    const path = '/api/v1/missions/' + slug
    const a =
      opts.attempt ?? (await this.attempt(token, slug === 'mosaic' ? mosaicSeed : seed, slug))
    const input = {
      attempt: a.id,
      generation: a.generation,
      base: a.base,
      tip: opts.tip ?? digest(randomUUID()).slice(0, 40),
      key: opts.key ?? randomUUID(),
      complete: opts.complete ?? false,
    }
    const res = await this.request(path + '/pushes', token, input)
    res.assertStatus(200)
    const grant = res.body()
    const files: Record<string, string> =
      slug === 'tracklets'
        ? {
            'swarm.json': JSON.stringify(record),
            'track.json': JSON.stringify({ ids: ['a', 'b', 'c', 'd'] }),
          }
        : {
            'swarm.json': JSON.stringify({ ...record, scope: 'diamond' }),
            'grid.json': JSON.stringify({ rows: ['00100', '01110', '11111', '01110', '00100'] }),
          }
    const data: Admission = {
      repo: 'test/' + slug,
      base: a.base,
      tip: input.tip,
      push: grant.id,
      tree: digest(input.tip),
      commit: 'subject',
      bytes: 431,
      files,
    }
    return { data, input, grant, confirm: path + '/pushes/' + grant.id + '/confirm' }
  }

  admit(data: Admission) {
    return this.internal('/internal/git/admit', data)
  }

  store(data: Admission) {
    const ref = reference(data.tip, data.base)
    this.repo.refs.set(data.repo + '/' + ref, data.tip)
    this.repo.snapshots.set(data.repo + '/' + data.tip, data)
    return ref
  }

  async publish(token: string, data: Admission) {
    const approval = await this.admit(data)
    approval.assertStatus(200)
    this.store(data)
    const res = await this.request(
      '/api/v1/missions/' + data.repo.split('/')[1] + '/pushes/' + data.push + '/confirm',
      token,
      {}
    )
    res.assertStatus(200)
    return res.body()
  }

  event(data: Admission, seq = '10'): GitEvent {
    return {
      repo: data.repo,
      ref_name: 'refs/swarm/c/' + data.tip,
      old: '0'.repeat(40),
      new: data.tip,
      correlation_id: data.push,
      _walgit: { seq, schema_version: 1 },
    }
  }

  async mission(slug = 'tracklets') {
    return Mission.resolve({ slug })
  }
}

declare module '@japa/runner/core' {
  interface TestContext {
    pilot: Pilot
  }
}
