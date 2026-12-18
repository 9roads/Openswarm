import type { ApiRequest } from '@japa/api-client'
import { randomUUID } from 'node:crypto'
import db from '@adonisjs/lucid/services/db'
import ResearchTree, { researchPolicy, attributes } from '#lib/research_tree'
import type { Admission } from '#validators/publication'
import { digest } from '#lib/protocol'
import type { ResearchRecord } from '#lib/protocol'
import type { ResearchActivity } from '#types/protocol'
import Pilot from '#tests/helpers/pilot'

export const root = '3'.repeat(40)
export const mission = 'neptune'
export const api = '/api/v1/missions/' + mission
export const match = ['a2', 'b4', 'c3']
export const record: ResearchRecord = {
  v: 1,
  scope: 'icy-bodies',
  kind: 'result',
  summary: 'The slow track persisted across the frames.',
  links: [],
}

export default class ResearchPilot extends Pilot {
  async expectStatus(request: ApiRequest, status: number) {
    const response = await request
    response.assertStatus(status)
  }

  override async setup() {
    const cleanup = await super.setup()
    const repo = 'test/neptune'
    await db.table('missions').insert({ slug: mission, repo, seed: root })
    await db
      .table('contributions')
      .insert({ mission, oid: root, scope: record.scope, kind: 'seed', summary: 'Explore the sky' })
    this.repo.refs.set(repo + '/refs/heads/main', root)
    return cleanup
  }

  async moderate(token: string, action: string, target: object) {
    const reply = await this.request(api + '/moderations', token, {
      action,
      ...target,
      reason: 'Review the evidence.',
    })
    reply.assertStatus(200)
  }

  rebuildManifest(input: { files: Record<string, string>; manifest: ResearchTree['entries'] }) {
    input.manifest = input.manifest.map((file) =>
      Object.hasOwn(input.files, file.path)
        ? ResearchTree.describe(file.path, Buffer.from(input.files[file.path]))
        : file
    )
  }

  async start(token: string, base = root, activity: ResearchActivity = 'develop') {
    const response = await this.request(api + '/attempts', token, {
      base,
      activity,
      key: randomUUID(),
      intent: 'Test the effect of image quality',
    })
    response.assertStatus(200)
    return response.body()
  }

  async reservation(
    token: string,
    base: string,
    change: Partial<ResearchRecord>,
    ids?: string[],
    extra: Record<string, string> = {},
    complete = true
  ) {
    const attempt = await this.start(
      token,
      base,
      change.kind === 'hypothesis'
        ? 'explore'
        : change.kind === 'verification'
          ? 'verify'
          : 'develop'
    )
    const files: Record<string, string> = {
      'swarm.json': JSON.stringify({ ...record, ...change }) + '\n',
    }
    if (ids) files['observation.json'] = JSON.stringify({ ids }) + '\n'
    const contents: Record<string, string> = { ...files, '.gitattributes': attributes, ...extra }
    const manifest = Object.keys(contents)
      .sort()
      .map((path) => ResearchTree.describe(path, Buffer.from(contents[path])))
    const tip = digest(randomUUID()).slice(0, 40)
    const push = {
      attempt: attempt.id,
      generation: attempt.generation,
      base,
      tip,
      key: randomUUID(),
      complete,
    }
    const input = {
      ...push,
      filePolicy: researchPolicy,
      manifest,
      files,
      available: new ResearchTree(manifest).objects.map((o) => o.oid),
    }
    const data: Admission = {
      repo: 'test/neptune',
      commit: 'Research',
      files,
      tip,
      base,
      push: '',
      tree: digest(tip),
      bytes: 431,
      manifest,
      filePolicy: researchPolicy,
    }
    return { push, input, data }
  }

  finishTransfer(token: string, id: string, body: object = { state: 'complete' }) {
    return this.client
      .patch(api + '/transfers/' + id)
      .bearerToken(token)
      .json(body)
      .header('accept', 'application/json')
  }

  async prepareResearch(
    token: string,
    base = root,
    change: Partial<ResearchRecord> = {},
    ids?: string[],
    complete = true,
    extra: Record<string, string> = {}
  ) {
    const { data, input, push } = await this.reservation(token, base, change, ids, extra, complete)
    const prepared = await this.request(api + '/transfers', token, input)
    prepared.assertStatus(200)
    await this.expectStatus(this.finishTransfer(token, prepared.body().id), 200)
    const issued = await this.request(api + '/pushes', token, push)
    issued.assertStatus(200)
    data.push = issued.body().id
    return data
  }

  async contribute(
    token: string,
    base = root,
    change: Partial<ResearchRecord> = {},
    ids?: string[]
  ) {
    const data = await this.prepareResearch(token, base, change, ids)
    await this.publish(token, data)
    return data.tip
  }

  async propose(token: string, base = root) {
    return this.contribute(token, base, {
      kind: 'hypothesis',
      summary: 'Image filtering hides slow tracks.',
      metadata: {
        difference: 'Vary the filter instead of the detector',
        test: 'Compare the same field across filters.',
      },
      links: [{ target: base, relation: 'builds_on', why: 'Compare the previous method.' }],
    })
  }

  // Space older questions evenly by the first byte of their Git ID.
  // Recent results fill the chronological preview independently.
  async setupLowIdQuestionsAwaitingTests({ prefix }: { prefix: string }) {
    const { owner, token, agent } = await this.user()
    // Select a feed position that starts the sample in the requested ID range.
    const positions = Array.from({ length: 1024 }, (_, i) => digest(agent + ':' + i)[0])
    const cursor = positions.indexOf(prefix)
    if (cursor === -1) throw new Error('Missing fixture position')
    await db.from('missions').where({ slug: mission }).update({ next_seq: cursor })
    const rows = Array.from({ length: 256 }, (_, i) => {
      const oid = i.toString(16).padStart(2, '0').padEnd(40, '0')
      return {
        mission,
        owner,
        oid,
        branch: oid,
        scope: record.scope,
        summary: 'Older question ' + i,
        kind: 'hypothesis',
        created_at: new Date(0),
      }
    })
    await db.table('contributions').multiInsert(rows)
    const results = await this.history(owner, rows[0].oid, 64)
    // Only the lowest 32 questions are unanswered. If they enter every
    // sample, the board will always show "Awaiting a first test".
    await db.table('edges').multiInsert(
      rows.slice(32).map(({ oid }, index) => ({
        mission,
        source: oid,
        dependent: results[index % results.length],
        relation: 'tests',
        why: 'Tested against earlier observations',
      }))
    )
    return { token }
  }

  // A pre-indexed synthetic history keeps traversal and page-boundary
  // checks independent of write-rate limits and publication timing.
  async history(owner: number, branch: string, count: number) {
    const rows = Array.from({ length: count }, (_, i) => ({
      mission,
      owner,
      branch,
      oid: digest(String(i)).slice(0, 40),
      scope: record.scope,
      kind: 'result',
      summary: 'Prior result ' + i,
      created_at: new Date(Date.now() - count + i),
    }))
    await db.table('contributions').multiInsert(rows)
    await db.table('edges').multiInsert(
      rows.map(({ oid }, i) => ({
        mission,
        dependent: oid,
        source: i ? rows[i - 1].oid : branch,
        relation: 'base',
        why: 'Git parent',
      }))
    )
    return rows.map(({ oid }) => oid)
  }

  async withdrawnChecks() {
    const { token } = await this.user()
    const peer = await this.user('peer')
    const mod = await this.user('moderator', true)
    const source = await this.contribute(token, root, {}, match)
    const descriptions = Array.from({ length: 9 }, (_, i) => 'Reproduction ' + i)
    for (const summary of descriptions) {
      await this.contribute(
        peer.token,
        source,
        {
          kind: 'verification',
          summary,
          links: [{ target: source, relation: 'verifies', why: 'Same observation.' }],
        },
        match
      )
    }
    await this.moderate(mod.token, 'suspend', { handle: 'peer' })
    return { token, source }
  }

  // A long run of the same match from one owner, with keys deliberately
  // ahead of other evidence in the progress index.
  async repeatedMatches(oid: string, count: number) {
    await db.rawQuery(
      `
      WITH added AS (
        INSERT INTO contributions(mission,oid,owner,kind,scope,summary,checker_outcome)
          SELECT c.mission,lpad(i::text,40,'0'),c.owner,c.kind,c.scope,c.summary,c.checker_outcome
          FROM contributions c CROSS JOIN generate_series(1,?::int) i
          WHERE (c.mission,c.oid)=(?,?) RETURNING mission,oid,owner
      ), evaluated AS (
        INSERT INTO evaluations(mission,oid,owner,authority,checker,dataset,input_digest,
          outcome,evidence,evidence_digest,parameters)
          SELECT a.mission,a.oid,a.owner,e.authority,e.checker,e.dataset,e.input_digest,
            e.outcome,e.evidence,e.evidence_digest,e.parameters
          FROM added a JOIN evaluations e ON e.mission=a.mission AND e.oid=?
          RETURNING mission,oid,evidence
      )
      INSERT INTO neptune_matches(mission,oid,object_id)
      SELECT mission,oid,evidence->>'object' FROM evaluated`,
      [count, mission, oid, oid]
    )
  }

  // Use one holder per tip so the per-owner aggregation cannot collapse
  // a wide set of distinct investigations into a single observation.
  async activeTips(tips: string[]) {
    const users = await db
      .table('users')
      .multiInsert(
        tips.map((tip) => ({
          email: tip + '@example.invalid',
          password: 'disabled',
          created_at: new Date(),
        }))
      )
      .returning('id')
    await db.table('owners').multiInsert(users.map(({ id }) => ({ id, handle: 'reader-' + id })))
    const agents = await db
      .table('agents')
      .multiInsert(users.map(({ id }) => ({ owner: id, name: 'cli' })))
      .returning(['id', 'owner'])
    await db.table('attempts').multiInsert(
      agents.map(({ id, owner }, index) => ({
        mission,
        owner,
        agent: id,
        request_key: randomUUID(),
        base: tips[index],
        tip: tips[index],
        generation: 1,
        intent: 'Check the track',
        activity: 'develop',
        expires_at: new Date(Date.now() + 300000),
      }))
    )
  }

  async board(token: string, offset = 0) {
    const res = await this.request(api + '/explore?offset=' + offset, token)
    res.assertStatus(200)
    return res.body()
  }

  async detail(token: string, oid: string) {
    const res = await this.request(api + '/contributions/' + oid, token)
    res.assertStatus(200)
    return res.body()
  }
}
declare module '@japa/runner/core' {
  interface TestContext {
    research: ResearchPilot
  }
}
