import { randomUUID } from 'node:crypto'
import { test } from '@japa/runner'
import ace from '@adonisjs/core/services/ace'
import SwarmExploration from '../../commands/swarm_exploration.js'
import db from '@adonisjs/lucid/services/db'
import { api as tracklets, record as trackletsRecord } from '#tests/helpers/pilot'
import ResearchPilot, {
  api,
  record,
  match,
  mission,
  otherTrack,
  bright,
} from '#tests/helpers/research'
import swarm from '#config/swarm'

test.group('Open research', (group) => {
  group.setup(() => {
    ace.ui.switchMode('raw')
    return () => ace.ui.switchMode('normal')
  })

  group.each.setup(async ({ context }) => {
    context.research = new ResearchPilot(context.client)
    return context.research.setup()
  })

  test('Neptune allows guest research', async ({ research: f }) => {
    const { token } = await f.user()
    const response = await f.request(api, token)
    response.assertStatus(200)
    response.assertBodyContains({ guest: { workspace: true, exec: true, run: true } })
  })

  test('Neptune identifies the LFS transfer origin and bucket', async ({ research: f }) => {
    const { token } = await f.user()
    const response = await f.request(api, token)
    response.assertStatus(200)
    response.assertBodyContains({
      storage: { origin: new URL(swarm.emulatorPublic).origin, bucket: swarm.bucket },
    })
  })

  test('an empty board offers exploration and keeps its cursor on repeated reads', async ({
    research: f,
    assert,
  }) => {
    const { token } = await f.user()
    const board = await f.board(token)
    assert.equal(board.policy, 'research')
    assert.equal(board.research.exploration.probability, 1)
    assert.isNull(board.research.progress.confirmed)
    assert.lengthOf(board.research.objectives, 3)
    assert.deepEqual(board, await f.board(token))
  })

  test('a new question can branch from a finding while several people use that same base', async ({
    research: f,
    assert,
  }) => {
    const first = await f.user()
    const second = await f.user('second')
    const h = await f.propose(first.token)
    const source = await f.contribute(first.token, h, {
      types: ['failure'],
      links: [{ target: h, relation: 'tests', why: 'A noise spike invalidated the test.' }],
    })
    const fork = await f.propose(second.token, source)
    const result = await f.contribute(first.token, source, {
      links: [{ target: fork, relation: 'uses_data', why: 'Reused the filter.' }],
    })
    const original = await f.detail(first.token, result)
    const nested = await f.detail(first.token, fork)
    assert.equal(original.research.branch, h)
    assert.equal(nested.research.branch, fork)
    const a = await f.start(first.token, source)
    const b = await f.start(second.token, source)
    assert.notEqual(a.id, b.id)
    const board = await f.board(first.token)
    const branch = await f.detail(first.token, h)
    assert.deepEqual(board.research.exploration, { probability: 0.1 })
    assert.deepEqual(branch.research.active, [{ branch: h, researchers: 2 }])
    const check = await f.contribute(second.token, result, {
      types: ['verification'],
      links: [{ target: result, relation: 'verifies', why: 'Repeat the exact procedure.' }],
    })
    const verified = await f.detail(second.token, result)
    assert.equal(verified.research.checks, 1)
    const dispute = await f.contribute(first.token, check, {
      types: ['dispute'],
      links: [{ target: result, relation: 'refutes', why: 'Image noise invalidates this result.' }],
    })
    const inspected = await f.detail(second.token, result)
    assert.isTrue(inspected.disputed)
    assert.equal(inspected.research.checks, 0)
    assert.isTrue(inspected.backlinks.some((l: { oid: string }) => l.oid === dispute))
  })

  test('a note or ordinary citation leaves the hypothesis open until an explicit test and a restriction reopens it', async ({
    research: f,
    assert,
  }) => {
    const { token } = await f.user()
    const h = await f.propose(token)
    const note = await f.contribute(token, h, {
      links: [{ target: h, relation: 'builds_on', why: 'Interesting idea.' }],
    })
    const reason = async () => {
      const { items } = await f.board(token)
      return items.find((r: { oid: string }) => r.oid === h).reason
    }
    assert.equal(await reason(), 'Awaiting a first test')
    const wrong = await f.prepareResearch(token, h, {
      links: [{ target: note, relation: 'tests', why: 'This is not a hypothesis.' }],
    })
    await f.expectStatus(f.admit(wrong), 422)
    const rejected = await db.from('publications').where({ mission, id: wrong.push }).first()
    await f.expectStatus(
      f.request(api + '/attempts/' + rejected.attempt + '/release', token, { generation: 1 }),
      200
    )
    const failure = await f.contribute(token, h, {
      types: ['failure'],
      links: [{ target: h, relation: 'tests', why: 'Filter removed a known object.' }],
    })
    assert.equal(await reason(), 'No active researchers')
    const mod = await f.user('moderator', true)
    await f.expectStatus(
      f.request(api + '/moderations', mod.token, {
        action: 'restrict',
        oid: failure,
        reason: 'Restricted test',
      }),
      200
    )
    assert.equal(await reason(), 'Awaiting a first test')
  })

  test('the board uses the current mission rate across pages and visible work', async ({
    research: f,
    assert,
  }) => {
    const { token } = await f.user()
    const question = await f.propose(token)
    assert.deepEqual(await f.exploration(token), { probability: 0.1 })
    const command = await ace.create(SwarmExploration, [mission, '15'])
    await command.exec()
    command.assertSucceeded()
    command.assertLog('neptune exploration: 15%')
    assert.deepEqual(await f.exploration(token), { probability: 0.15 })
    assert.deepEqual(await f.exploration(token, 1), { probability: 0.15 })
    const mod = await f.user('mod', true)
    await f.moderate(mod.token, 'restrict', { oid: question })
    assert.deepEqual(await f.exploration(token), { probability: 1 })
    await f.moderate(mod.token, 'restore', { oid: question })
    assert.deepEqual(await f.exploration(token), { probability: 0.15 })
  })

  test('another mission’s reports and rate do not change the Tracklets draw', async ({
    research: f,
  }) => {
    const { token } = await f.user()
    const command = await ace.create(SwarmExploration, [mission, '70'])
    await command.exec()
    command.assertSucceeded()
    await f.propose(token)
    const empty = await f.request(tracklets + '/explore', token)
    empty.assertStatus(200)
    empty.assertBodyContains({ research: { exploration: { probability: 1 } } })

    const other = await ace.create(SwarmExploration, ['tracklets'])
    await other.exec()
    other.assertSucceeded()
    other.assertLog('tracklets exploration: 10%')
    const { data } = await f.grant(token, { complete: true })
    await f.publish(token, data)
    const board = await f.request(tracklets + '/explore', token)
    board.assertStatus(200)
    board.assertBodyContains({ research: { exploration: { probability: 0.1 } } })
  })

  test('a rate of {percent}% applies only after the first visible report')
    .with([{ percent: 0 }, { percent: 100 }])
    .run(async ({ research: f, assert }, { percent }) => {
      const { token } = await f.user()
      const command = await ace.create(SwarmExploration, [mission, String(percent)])
      await command.exec()
      command.assertSucceeded()
      assert.deepEqual(await f.exploration(token), { probability: 1 })
      await f.contribute(token)
      assert.deepEqual(await f.exploration(token), { probability: percent / 100 })
    })

  test('the operator cannot set an invalid percentage of {percent}')
    .with(['101', '1.5', 'ten', '1e1'].map((percent) => ({ percent })))
    .run(async ({ research: f, assert }, { percent }) => {
      const { token } = await f.user()
      await f.propose(token)
      const command = await ace.create(SwarmExploration, [mission, percent])
      await command.exec()
      command.assertFailed()
      command.assertLogMatches(/whole percentage/, 'stderr')
      assert.deepEqual(await f.exploration(token), { probability: 0.1 })
    })

  test('disabled missions cannot be reconfigured', async () => {
    await db.from('missions').where({ slug: mission }).update({ enabled: false })
    const command = await ace.create(SwarmExploration, [mission, '80'])
    await command.exec()
    command.assertFailed()
    command.assertLogMatches(/unknown mission/, 'stderr')
  })

  test('logout ends live work without changing the mission rate', async ({
    research: f,
    client,
    assert,
  }) => {
    const { token } = await f.user()
    const peer = await f.user('peer')
    const question = await f.propose(token)
    await f.contribute(token, question)
    await f.start(token, question)
    const before = await f.exploration(peer.token)
    const logout = await client.delete('/api/v1/tokens/current').bearerToken(token)
    logout.assertStatus(200)
    const detail = await f.detail(peer.token, question)
    assert.isEmpty(detail.research.active)
    assert.deepEqual(await f.exploration(peer.token), before)
  })

  test('stores one decision across retries and rejects replacement draws', async ({
    research: f,
    assert,
  }) => {
    const { token } = await f.user()
    const h = await f.propose(token)
    const peer = await f.user('peer')
    const result = await f.contribute(peer.token, h)
    const decision = {
      sample: 6,
      probability: 0.5,
      draw: 0.3,
      reason: 'Independent check requested',
    }
    const input = {
      base: result,
      activity: 'verify',
      intent: 'Repeat a test',
      key: randomUUID(),
      decision,
    }
    const start = (body: object) => f.request(api + '/attempts', token, body)
    const attempt = await start(input)
    attempt.assertStatus(200)
    const command = await ace.create(SwarmExploration, [mission, '0'])
    await command.exec()
    command.assertSucceeded()
    const repeat = await start(input)
    assert.equal(repeat.body().id, attempt.body().id)
    assert.deepEqual(repeat.body().decision, decision)
    assert.equal(repeat.body().branch, h)
    await f.expectStatus(start({ ...input, decision: { ...decision, draw: 0.2 } }), 409)
    const changes = await f.request(api + '/changes', token)
    const latest = changes.body().events.at(-1).latest
    assert.deepEqual(latest.decision, decision)
    assert.equal(latest.branch, h)
  })

  test('progress requires a peer check of trusted observations and deduplicates classifications and alternate tracks', async ({
    research: f,
    assert,
  }) => {
    const author = await f.user()
    const peer = await f.user('peer')
    const progress = async () => {
      const { research } = await f.board(author.token)
      return research.progress
    }
    const metadata = {
      object: 'planet-nine',
      confirmed: true,
      metric: { name: 'precision', conditions: ['field-a', true, null] },
    }
    const note = await f.contribute(author.token, null, { metadata })
    assert.deepInclude(await f.detail(peer.token, note), { metadata })
    assert.include(await progress(), { confirmed: null })
    const source = await f.contribute(author.token, note, {}, match)
    const verify = {
      types: ['verification'],
      links: [{ target: source, relation: 'verifies', why: 'Use identical inputs.' }],
    } as const
    const report = { types: [...verify.types], links: [...verify.links] }
    const self = await f.prepareResearch(
      author.token,
      source,
      { ...report, activity: 'develop' },
      match
    )
    await f.expectStatus(f.admit(self), 422)
    const bad = await f.prepareResearch(peer.token, source, report, otherTrack)
    await f.expectStatus(f.admit(bad), 422)
    assert.include(await progress(), { candidates: 1 })
    const verification = await f.contribute(peer.token, source, report, match)
    assert.deepEqual(await progress(), {
      confirmed: 1,
      candidates: 0,
      objects: [
        {
          id: bright.id,
          field: match.field,
          scopes: ['icy-bodies', 'dwarf-planets'],
          source,
          verification,
        },
      ],
    })
    await f.contribute(author.token, null, {}, otherTrack)
    await f.contribute(
      author.token,
      null,
      {},
      { ...otherTrack, measurements: otherTrack.measurements.map((p) => ({ ...p, sigma: 0.2 })) }
    )
    assert.include(await progress(), { candidates: 1 })
    await f.contribute(peer.token, source, {
      types: ['dispute'],
      links: [{ target: source, relation: 'refutes', why: 'Incorrect time base.' }],
    })
    assert.include(await progress(), { confirmed: 0 })
  })

  test('a matching manifest rejects {reason} before reserving quota')
    .with([
      { reason: 'a password field', metadata: { password: 'short' } },
      { reason: 'a signed URL', metadata: { url: 'https://test.invalid?X-Goog-Signature=secret' } },
      { reason: 'a large value', metadata: { file: 'x'.repeat(3100) } },
      { reason: 'an oversized array', metadata: { ids: Array(33).fill('a') } },
      { reason: 'a deep object', metadata: { field: { a: { b: { c: { d: 1 } } } } } },
      { reason: 'a compound key with spaces', metadata: { 'weird key': 3 } },
      {
        reason: 'credentials in a URL',
        metadata: { auth: 'https://me:password@example.invalid/data' },
      },
      { reason: 'a bearer credential', metadata: { name: 'Bearer example' } },
      { reason: 'a control character', metadata: { line: '\r\n' } },
      { reason: 'a signature', metadata: { signature: 'short' } },
    ])
    .run(async ({ research: f, assert }, { metadata }) => {
      const { token } = await f.user()
      const { input } = await f.reservation(token, null, { metadata })
      const rejected = await f.request(api + '/transfers', token, input)
      rejected.assertStatus(422)
      assert.equal(rejected.body().errors[0].rule, 'invalidMetadata')
      assert.isEmpty(await db.from('research_transfers'))
    })

  test('hypotheses reject {reason}')
    .with([
      { reason: 'a score', change: { score: 0.5 }, rule: 'unscored' },
      {
        reason: 'a missing test',
        change: { metadata: { difference: 'Different filter' } },
        rule: 'required',
      },
      {
        reason: 'a blank difference',
        change: { metadata: { test: 'Check sensitivity', difference: '   ' } },
        rule: 'regex',
      },
      { reason: 'no closest work', change: { links: [] }, rule: 'closestWork' },
      {
        reason: 'an inappropriate testing claim',
        change: {
          links: [
            { target: 'e'.repeat(40), relation: 'builds_on', why: 'Closest work.' },
            { target: 'e'.repeat(40), relation: 'tests', why: 'No result yet.' },
          ],
        },
        rule: 'invalidLinks',
      },
    ])
    .run(async ({ research: f, assert }, { change, rule }) => {
      const { token } = await f.user()
      const source = await f.contribute(token)
      const { input } = await f.reservation(token, source, {})
      input.files['swarm.json'] = JSON.stringify({
        ...record,
        types: ['hypothesis'],
        links: [{ target: source, relation: 'builds_on', why: 'Closest work.' }],
        metadata: { difference: 'Different filter', test: 'Compare sensitivities' },
        ...change,
      })
      f.rebuildManifest(input)
      const rejected = await f.request(api + '/transfers', token, input)
      rejected.assertStatus(422)
      assert.equal(rejected.body().errors[0].rule, rule)
    })

  test('rejects {reason} in a submitted observation')
    .with([
      { reason: 'a practice field', observation: { ...match, field: 'T01' }, rule: 'enum' },
      { reason: 'a nonexistent field', observation: { ...match, field: 'Q16' }, rule: 'enum' },
      {
        reason: 'too few measurements',
        observation: { ...match, measurements: match.measurements.slice(0, 2) },
        rule: 'array.minLength',
      },
      {
        reason: 'a repeated product',
        observation: { ...match, measurements: [...match.measurements, match.measurements[0]] },
        rule: 'distinct',
      },
      {
        reason: 'a coordinate outside the image',
        observation: { ...match, measurements: match.measurements.map((p) => ({ ...p, ra: 361 })) },
        rule: 'range',
      },
      {
        reason: 'a numeric string',
        observation: {
          ...match,
          measurements: match.measurements.map((p) => ({ ...p, dec: '1' })),
        },
        rule: 'number',
      },
      {
        reason: 'an extra property',
        observation: { ...match, confirmed: true },
        rule: 'invalid_observation',
      },
      {
        reason: 'an unknown measurement field',
        observation: {
          ...match,
          measurements: match.measurements.map((p) => ({ ...p, unexpected: true })),
        },
        rule: 'invalid_observation',
      },
    ])
    .run(async ({ research: f, assert }, { observation, rule }) => {
      const { token } = await f.user()
      const { input } = await f.reservation(token, null, {}, match)
      input.files['observation.json'] = JSON.stringify(observation)
      f.rebuildManifest(input)
      const response = await f.request(api + '/transfers', token, input)
      response.assertStatus(422)
      assert.equal(response.body().error ?? response.body().errors[0].rule, rule)
    })

  test('discovery and inspection count independent owners once across repeated reports', async ({
    research: f,
    assert,
  }) => {
    const { token } = await f.user()
    const peer = await f.user('peer')
    const other = await f.user('other')
    const oid = await f.contribute(token, null, { summary: 'Orbital observation' }, match)
    for (const author of [peer, peer, other]) {
      await f.contribute(
        author.token,
        oid,
        {
          types: ['verification'],
          links: [{ target: oid, relation: 'verifies', why: 'Repeated the observation.' }],
        },
        match
      )
    }
    const detail = await f.detail(token, oid)
    assert.equal(detail.research.checks, 2)
    assert.equal(detail.replicated, 2)
    const board = await f.board(token)
    assert.include(
      board.items.find((item: { oid: string }) => item.oid === oid),
      { replicated: 2 }
    )
    const search = await f.request(api + '/search?q=orbital', token)
    search.assertStatus(200)
    assert.include(search.body().items[0], { oid, replicated: 2 })
  })

  test('a negative catalogue match remains visible without inventing a discovery', async ({
    research: f,
    assert,
  }) => {
    const { token } = await f.user()
    const tip = await f.contribute(
      token,
      null,
      {},
      {
        ...match,
        measurements: match.measurements.map((p) => ({ ...p, kind: 'prediction' as const })),
      }
    )
    const detail = await f.detail(token, tip)
    const board = await f.board(token)
    assert.equal(detail.outcome, 'failed')
    assert.deepEqual(board.research.progress, { confirmed: null, candidates: 0, objects: [] })
  })

  test('{reason} withdraws confirmation from progress and reports')
    .with([
      { reason: 'a restricted verification', action: 'restrict' },
      { reason: 'a suspended verifier', action: 'suspend' },
    ])
    .run(async ({ research: f, assert }, { action }) => {
      const { token } = await f.user()
      const peer = await f.user('peer')
      const mod = await f.user('moderator', true)
      const oid = await f.contribute(token, null, {}, match)
      const check = await f.contribute(
        peer.token,
        oid,
        {
          types: ['verification'],
          links: [{ target: oid, relation: 'verifies', why: 'Repeat the same track.' }],
        },
        match
      )
      const original = await f.detail(token, oid)
      assert.equal(original.reports.confirmed, 1)
      await f.moderate(
        mod.token,
        action,
        action === 'restrict' ? { oid: check } : { handle: 'peer' }
      )
      const board = await f.board(token)
      const detail = await f.detail(token, oid)
      assert.include(board.research.progress, { confirmed: 0, candidates: 1 })
      assert.equal(detail.reports.confirmed, 0)
      assert.equal(detail.research.checks, 0)
      assert.equal(detail.replicated, 0)
    })

  test('the first eligible verification by commit ID wins for each survey object', async ({
    research: f,
    assert,
  }) => {
    const author = await f.user()
    const first = await f.user('first')
    const second = await f.user('second')
    const source = await f.contribute(author.token, null, {}, match)
    const verify = (token: string) =>
      f.contribute(
        token,
        source,
        {
          types: ['verification'],
          links: [{ target: source, relation: 'verifies', why: 'Same track.' }],
        },
        match
      )
    const reports = [await verify(first.token), await verify(second.token)].sort()
    const board = await f.board(author.token)
    assert.lengthOf(board.research.progress.objects, 1)
    assert.equal(board.research.progress.objects[0].verification, reports[0])
    assert.equal(board.research.progress.objects[0].source, source)
  })

  test('a long suspended history loses credit immediately and reconciliation finds another author', async ({
    research: f,
    assert,
  }) => {
    const author = await f.user()
    const other = await f.user('other')
    const mod = await f.user('moderator', true)
    const source = await f.contribute(author.token, null, {}, match)
    await f.repeatedMatches(source, 96)
    const report = await f.contribute(
      other.token,
      source,
      {
        types: ['verification'],
        links: [{ target: source, relation: 'verifies', why: 'Same track.' }],
      },
      match
    )
    const fallback = await f.contribute(other.token, null, {}, match)
    const initial = await f.board(other.token)
    assert.equal(initial.research.progress.objects[0].verification, report)
    await f.moderate(mod.token, 'suspend', { handle: 'researcher' })
    const withdrawn = await f.board(other.token)
    assert.deepEqual(withdrawn.research.progress, {
      confirmed: null,
      candidates: 0,
      objects: [],
      partial: true,
    })
    const examined = () => db.from('neptune_matches').where({ mission, preferred: false })
    assert.isEmpty(await examined())
    await f.expectStatus(f.internal('/internal/reconcile', {}), 200)
    const batch = await examined()
    assert.isAtLeast(batch.length, 9)
    assert.isAtMost(batch.length, 32 + 9 + 1)
    for (let i = 0; i < 3; i++) await f.expectStatus(f.internal('/internal/reconcile', {}), 200)
    const refreshed = await f.board(other.token)
    assert.deepEqual(refreshed.research.progress, {
      confirmed: 0,
      candidates: 1,
      objects: [
        {
          id: bright.id,
          field: match.field,
          scopes: ['icy-bodies', 'dwarf-planets'],
          source: fallback,
          verification: null,
        },
      ],
    })
    await f.moderate(mod.token, 'reinstate', { handle: 'researcher' })
    const restored = await f.board(other.token)
    assert.equal(restored.research.progress.objects[0].verification, report)
  })

  test('withdrawing a full page of reports keeps the candidate and marks progress partial', async ({
    research: f,
    assert,
  }) => {
    const { token, source } = await f.withdrawnChecks()
    const board = await f.board(token)
    assert.deepEqual(board.research.progress, {
      partial: true,
      confirmed: 0,
      candidates: 1,
      objects: [
        {
          id: bright.id,
          field: match.field,
          scopes: ['icy-bodies', 'dwarf-planets'],
          source,
          verification: null,
        },
      ],
    })
  })

  test('a newer automatic decision can withdraw an indexed discovery', async ({
    research: f,
    assert,
  }) => {
    const author = await f.user()
    const other = await f.user('other')
    const source = await f.contribute(author.token, null, {}, match)
    const report = await f.contribute(
      other.token,
      source,
      {
        types: ['verification'],
        links: [{ target: source, relation: 'verifies', why: 'Same track.' }],
      },
      match
    )
    const before = await f.board(author.token)
    assert.equal(before.research.progress.confirmed, 1)
    const previous = await db.from('evaluations').where({ mission, oid: report }).firstOrFail()
    await db.table('evaluations').insert({
      ...previous,
      id: randomUUID(),
      checker: 'new-checker',
      superseded: previous.id,
      created_at: new Date(Date.now() + 1),
      outcome: 'failed',
    })
    const after = await f.board(author.token)
    assert.include(after.research.progress, { confirmed: 0, candidates: 1 })
  })

  test('a Develop submission cannot formally verify a hypothesis', async ({ research: f }) => {
    const author = await f.user()
    const peer = await f.user('peer')
    const h = await f.propose(author.token)
    const data = await f.prepareResearch(peer.token, h, {
      activity: 'develop',
      types: ['verification'],
      links: [{ target: h, relation: 'verifies', why: 'No evidence to repeat yet.' }],
    })
    const response = await f.admit(data)
    response.assertStatus(422)
    response.assertBodyContains({ error: 'invalid_verification_target' })
  })

  test('Tracklets admits explicit tests of a hypothesis', async ({ research: f }) => {
    const { token } = await f.user()
    const h = await f.grant(token, { complete: true })
    h.data.files['swarm.json'] = JSON.stringify({
      ...trackletsRecord,
      types: ['hypothesis'],
      metadata: { difference: 'Model acceleration', test: 'Compare residuals' },
    })
    await f.publish(token, h.data)
    const { data } = await f.grant(token, { complete: true })
    data.files['swarm.json'] = JSON.stringify({
      ...trackletsRecord,
      links: [{ target: h.data.tip, relation: 'tests', why: 'Check a research hypothesis.' }],
    })
    const response = await f.admit(data)
    response.assertStatus(200)
  })

  test('search keeps a newer equal match ahead of a peer-cited older result', async ({
    research: f,
    assert,
  }) => {
    const { token } = await f.user()
    const peer = await f.user('peer')
    const older = await f.contribute(token)
    const latest = await f.contribute(token)
    await f.contribute(peer.token, null, {
      summary: 'Checked for sensor noise.',
      links: [{ target: older, relation: 'uses_data', why: 'Used the first frame.' }],
    })
    const response = await f.request(api + '/search?q=persisted', token)
    response.assertStatus(200)
    assert.deepEqual(
      response.body().items.map((item: { oid: string }) => item.oid),
      [latest, older]
    )
  })

  test('an unknown investigation activity is rejected', async ({ research: f }) => {
    const { token } = await f.user()
    const response = await f.request(api + '/attempts', token, {
      base: null,
      key: randomUUID(),
      intent: 'Test the slow tracks.',
      activity: 'unknown',
    })
    response.assertStatus(422)
  })

  test('a new investigation defaults to develop and preserves its declared activity on replay', async ({
    research: f,
  }) => {
    const { token } = await f.user()
    const input = { base: null, key: randomUUID(), intent: 'Test the slow tracks.' }
    const started = await f.request(api + '/attempts', token, input)
    started.assertStatus(200)
    started.assertBodyContains({ activity: 'develop' })
    const retry = await f.request(api + '/attempts', token, { ...input, activity: 'develop' })
    retry.assertStatus(200)
    retry.assertBodyContains({ id: started.body().id, activity: 'develop', replayed: true })
    const conflict = await f.request(api + '/attempts', token, { ...input, activity: 'explore' })
    conflict.assertStatus(409)
    conflict.assertBodyContains({ error: 'key_reused' })
  })

  test('a decision rejects {reason}')
    .with([
      { reason: 'a negative sample', change: { sample: -1 } },
      { reason: 'a fractional sample', change: { sample: 1.5 } },
      { reason: 'a probability above one', change: { probability: 1.1 } },
      { reason: 'a negative draw', change: { draw: -0.1 } },
      { reason: 'a string draw', change: { draw: '0.3' } },
    ])
    .run(async ({ research: f }, { change }) => {
      const { token } = await f.user()
      await f.expectStatus(
        f.request(api + '/attempts', token, {
          base: null,
          key: randomUUID(),
          intent: 'Look for alternatives',
          decision: { probability: 0.2, draw: 0.4, ...change },
        }),
        422
      )
    })

  test('Tracklets accepts research {field}')
    .with([
      { field: 'decision', value: { probability: 0.2, draw: 0.4 } },
      { field: 'activity', value: 'verify' },
    ])
    .run(async ({ research: f }, { field, value }) => {
      const { token } = await f.user()
      const original = await f.grant(token, { complete: true })
      await f.publish(token, original.data)
      const peer = await f.user('peer')
      const response = await f.request(tracklets + '/attempts', peer.token, {
        base: original.data.tip,
        key: randomUUID(),
        intent: 'Check an input',
        [field]: value,
      })
      response.assertStatus(200)
      response.assertBodyContains({ [field]: value })
    })

  test('only visible Git ancestry connects an active branch to its subtree', async ({
    research: f,
    assert,
  }) => {
    const { token } = await f.user()
    const peer = await f.user('peer')
    const mod = await f.user('moderator', true)
    const h = await f.propose(token)
    const intermediate = await f.contribute(token, h)
    const fork = await f.propose(token, intermediate)
    const result = await f.contribute(token, fork)
    const other = await f.propose(token)
    const sibling = await f.contribute(peer.token, other, {
      links: [{ target: h, relation: 'builds_on', why: 'Same observation, different approach.' }],
    })
    await f.start(token, result)
    await f.start(peer.token, sibling)
    const visible = await f.detail(token, h)
    assert.deepEqual(visible.research.active, [{ branch: fork, researchers: 1 }])
    await f.moderate(mod.token, 'restrict', { oid: intermediate })
    const hidden = await f.detail(token, h)
    assert.isEmpty(hidden.research.active)
    await f.moderate(mod.token, 'restrict', { oid: fork })
    const child = await f.detail(token, result)
    assert.isNull(child.research.branch)
    assert.isNull(child.hypothesis)
    assert.isNull(child.parent)
    const active = await f.request(api + '/attempts', token)
    const work = active.body().items.find((a: { tip: string }) => a.tip === result)
    assert.isNull(work.branch)
    assert.isNull(work.hypothesis)
    assert.equal(work.activity, 'develop')
    const events = await f.request(api + '/changes', token)
    const latest = events
      .body()
      .events.find((e: { latest?: { tip: string } }) => e.latest?.tip === result && e.latest).latest
    assert.isNull(latest.branch)
    assert.isNull(latest.hypothesis)
    assert.equal(latest.activity, 'develop')
  })

  test('the subtree shows eight active branches and flags the rest', async ({
    research: f,
    assert,
  }) => {
    const { token } = await f.user()
    const h = await f.propose(token)
    const owners = await Promise.all(Array.from({ length: 9 }, (_, i) => f.user('reader' + i)))
    for (const owner of owners) {
      const child = await f.propose(owner.token, h)
      await f.start(owner.token, child)
    }
    const detail = await f.detail(token, h)
    assert.lengthOf(detail.research.active, 8)
    assert.isTrue(detail.research.more)
    assert.isFalse(detail.research.truncated)
  })

  test('the board interleaves unanswered questions, conflicts, checks and current work', async ({
    research: f,
    assert,
  }) => {
    const { token } = await f.user()
    const h = await f.propose(token)
    const tested = await f.propose(token)
    const result = await f.contribute(token, tested, {
      links: [{ target: tested, relation: 'tests', why: 'Ran the experiment.' }],
    })
    const second = await f.contribute(token)
    const disputed = await f.contribute(token)
    await f.contribute(token, null, {
      types: ['dispute'],
      links: [{ target: disputed, relation: 'refutes', why: 'Unstable control.' }],
    })
    await f.start(token, tested)
    const board = await f.board(token)
    const reasons = new Map(
      board.items.map((item: { oid: string; reason: string }) => [item.oid, item.reason])
    )
    assert.equal(reasons.get(h), 'Awaiting a first test')
    assert.equal(reasons.get(tested), 'Recent work')
    assert.equal(reasons.get(result), 'Needs an independent check')
    assert.equal(reasons.get(second), 'Needs an independent check')
    assert.equal(reasons.get(disputed), 'Conflicting evidence')
    assert.lengthOf(new Set([...reasons.values()].slice(0, 4)), 4)
  })

  test('inspect follows an independent file cursor without losing links', async ({
    research: f,
    assert,
  }) => {
    const { token } = await f.user()
    const files = Object.fromEntries(
      Array.from({ length: 22 }, (_, i) => ['research/' + i + '.md', 'Details.'])
    )
    const data = await f.prepareResearch(
      token,
      null,
      {
        links: [
          {
            target: await f.contribute(token),
            relation: 'builds_on',
            why: 'Source of the frames.',
          },
        ],
      },
      undefined,
      true,
      files
    )
    await f.publish(token, data)
    const seen: string[] = []
    let cursor: number | null = 0
    while (cursor !== null) {
      const page = await f.request(api + '/contributions/' + data.tip + '?files=' + cursor, token)
      page.assertStatus(200)
      assert.isAtMost(Buffer.byteLength(JSON.stringify(page.body())), 12288)
      assert.lengthOf(page.body().links, 1)
      assert.isNull(page.body().nextLinks)
      seen.push(...page.body().files.map((file: { path: string }) => file.path))
      cursor = page.body().nextFiles
      if (cursor !== null) assert.equal(cursor, seen.length)
      assert.isAtMost(seen.length, 24)
    }
    assert.deepEqual(
      seen,
      data.manifest!.map((entry) => entry.path)
    )
  })

  test('inspect can page to a long filename alongside a full track and metadata', async ({
    research: f,
    assert,
  }) => {
    const { token } = await f.user()
    const summary = '星'.repeat(480)
    const question = await f.contribute(token, null, {
      types: ['hypothesis'],
      summary,
      metadata: { difference: 'Use stacking', test: 'Measure recovery' },
    })
    const path = 'research/' + 'a'.repeat(228) + '.py'
    const run = await f.prepareResearch(
      token,
      question,
      {
        summary,
        metadata: { fields: [otherTrack.field], details: '月'.repeat(1000) },
        links: [{ target: question, relation: 'tests', why: 'Test the stack' }],
      },
      {
        field: otherTrack.field,
        measurements: otherTrack.measurements.map((p) => ({ ...p, sigma: 0.12345678901234567 })),
      },
      true,
      { [path]: '# Notes', 'research/run.py': 'print([])' }
    )
    await f.publish(token, run)
    const page = await f.request(api + '/contributions/' + run.tip + '?files=2', token)
    page.assertStatus(200)
    assert.equal(page.body().files[0].path, path)
    assert.equal(page.body().links[0].oid, question)
    assert.isAtMost(Buffer.byteLength(JSON.stringify(page.body())), 12288)
  })

  test('research reconciliation leaves numerical ranking off', async ({ research: f, assert }) => {
    const { token } = await f.user()
    await f.contribute(token)
    const response = await f.internal('/internal/reconcile', {})
    response.assertStatus(200)
    const result = response.body().results.find((r: { mission: string }) => r.mission === mission)
    assert.notProperty(result, 'refreshed')
  })

  test('older question sampling starting at {prefix} {behavior}')
    .with([
      { prefix: '7', behavior: 'skips the lowest IDs', wraps: false },
      { prefix: 'f', behavior: 'wraps to the lowest IDs', wraps: true },
    ])
    .run(async ({ research: f, assert }, { prefix, wraps }) => {
      const { token } = await f.setupLowIdQuestionsAwaitingTests({ prefix })
      const board = await f.board(token)
      const reasons = board.items.map((item: { reason: string }) => item.reason)
      assert.include(reasons, 'No active researchers')
      assert.equal(reasons.includes('Awaiting a first test'), wraps)
    })

  test('older unanswered questions stay visible while the chronological tail pages once', async ({
    research: f,
    assert,
  }) => {
    const { token, owner } = await f.user()
    const old = await f.propose(token)
    const history = await f.history(owner, old, 81)
    let board = await f.board(token)
    assert.isTrue(board.items.some((item: { oid: string }) => item.oid === old))
    const seen: string[] = []
    for (;;) {
      seen.push(...board.items.map((row: { oid: string }) => row.oid))
      assert.isAtMost(seen.length, 82)
      if (board.next === null) break
      assert.equal(board.next, seen.length)
      board = await f.board(token, board.next)
    }
    assert.sameMembers(seen, [old, ...history])
    assert.deepEqual(
      seen.slice(32),
      history.filter((oid) => !seen.slice(0, 32).includes(oid)).reverse()
    )
  })

  test('a subtree covers 128 active tips and signals a partial view at 129', async ({
    research: f,
    assert,
  }) => {
    const { token, owner } = await f.user()
    const h = await f.propose(token)
    const tips = await f.history(owner, h, 129)
    await f.activeTips(tips.slice(0, 128))
    const complete = await f.detail(token, h)
    assert.isFalse(complete.research.truncated)
    assert.deepEqual(complete.research.active, [{ branch: h, researchers: 128 }])
    await f.activeTips(tips.slice(128))
    const partial = await f.detail(token, h)
    assert.isTrue(partial.research.truncated)
    assert.deepEqual(partial.research.active, [{ branch: h, researchers: 128 }])
  })

  test('a deep ancestry view flags truncation and a closer inspection resolves it', async ({
    research: f,
    assert,
  }) => {
    const { token, owner } = await f.user()
    const h = await f.propose(token)
    const history = await f.history(owner, h, 257)
    await f.start(token, history.at(-1))
    const distant = await f.detail(token, h)
    assert.isTrue(distant.research.truncated)
    const close = await f.detail(token, history[0])
    assert.isFalse(close.research.truncated)
    assert.deepEqual(close.research.active, [{ branch: h, researchers: 1 }])
  })

  test('a reader can paginate without duplicates and search without embeddings or influence ranking', async ({
    research: f,
    assert,
  }) => {
    const { token } = await f.user()
    const ids = []
    for (let i = 0; i < 12; i++) ids.push(await f.propose(token))
    const first = await f.board(token)
    assert.deepEqual(first, await f.board(token))
    assert.notProperty(first, 'landscape')
    const second = await f.board(token, first.next)
    assert.sameMembers(
      [...first.items, ...second.items].map((r) => r.oid),
      ids
    )
    const search = await f.request(api + '/search?q=filtering', token)
    search.assertStatus(200)
    assert.equal(search.body().items[0].oid, ids.at(-1))
    assert.notProperty(await f.detail(token, ids[0]), 'influence')
  })
})
