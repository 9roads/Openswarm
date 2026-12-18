import { randomUUID } from 'node:crypto'
import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import { api as tracklets, record as legacyRecord, seed } from '#tests/helpers/pilot'
import ResearchPilot, { api, root, record, match, mission } from '#tests/helpers/research'
import swarm from '#config/swarm'

test.group('Open research', (group) => {
  group.each.setup(async ({ context }) => {
    context.research = new ResearchPilot(context.client)
    return context.research.setup()
  })

  test('an empty board offers exploration, hides task surfaces and keeps its cursor on repeated reads', async ({
    research: f,
    assert,
  }) => {
    const { token } = await f.user()
    const board = await f.board(token)
    assert.equal(board.policy, 'research')
    assert.notProperty(board, 'tasks')
    assert.equal(board.research.exploration.probability, 1)
    assert.isNull(board.research.progress.confirmed)
    assert.lengthOf(board.research.objectives, 3)
    assert.deepEqual(board, await f.board(token))
  })

  test('research missions disable {operation}')
    .with([
      { operation: 'the task list', path: 'tasks', body: undefined },
      { operation: 'task creation', path: 'tasks', body: {} },
      { operation: 'task claims', path: 'tasks/' + randomUUID() + '/claims', body: {} },
    ])
    .run(async ({ research: f }, { path, body }) => {
      const { token } = await f.user()
      const response = await f.request(api + '/' + path, token, body)
      response.assertStatus(404)
    })

  test('a new question can branch from a finding while several people use that same base', async ({
    research: f,
    assert,
  }) => {
    const first = await f.user()
    const second = await f.user('second')
    const h = await f.propose(first.token)
    const source = await f.contribute(first.token, h, {
      kind: 'failure',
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
    const weak = await f.board(first.token)
    assert.include(weak.research.exploration, { sample: 1, probability: 0.2 })
    const b = await f.start(second.token, source)
    assert.notEqual(a.id, b.id)
    const board = await f.board(first.token)
    const branch = await f.detail(first.token, h)
    assert.equal(board.research.exploration.probability, 0.5)
    assert.deepEqual(branch.research.active, [{ branch: h, researchers: 2 }])
    const check = await f.contribute(second.token, result, {
      kind: 'verification',
      links: [{ target: result, relation: 'verifies', why: 'Repeat the exact procedure.' }],
    })
    const verified = await f.detail(second.token, result)
    assert.equal(verified.research.checks, 1)
    const dispute = await f.contribute(first.token, check, {
      kind: 'dispute',
      links: [{ target: result, relation: 'refutes', why: 'Image noise invalidates this result.' }],
    })
    const inspected = await f.detail(second.token, result)
    assert.isTrue(inspected.disputed)
    assert.equal(inspected.research.checks, 0)
    assert.isTrue(inspected.backlinks.some((l: { oid: string }) => l.oid === dispute))
    assert.isEmpty(await db.from('tasks').where({ mission }))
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
      kind: 'failure',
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

  test('adaptive exploration counts one latest eligible research tip per owner', async ({
    research: f,
    assert,
  }) => {
    const { token } = await f.user('creator')
    const owners = await Promise.all(Array.from({ length: 6 }, (_, i) => f.user('member' + i)))
    const hypotheses = []
    for (let i = 0; i < 6; i++) hypotheses.push(await f.propose(token))
    const stats = async () => {
      const { research } = await f.board(token)
      return research.exploration
    }
    assert.include(await stats(), { probability: 0.2 })
    await f.start(token, hypotheses[1], 'verify')
    await f.start(token, hypotheses[2], 'explore')
    await f.start(token, root)
    for (const owner of owners) await f.start(owner.token, hypotheses[0])
    assert.deepEqual(await stats(), { branches: 1, sample: 6, probability: 0.5, concentration: 1 })
    for (const owner of owners.slice(3)) {
      const agent = await f.token(owner.owner)
      await f.start(agent.token, hypotheses[1])
    }
    assert.deepEqual(await stats(), {
      branches: 2,
      sample: 6,
      probability: 0.23,
      concentration: 0.4,
    })
    for (const [i, owner] of owners.entries()) await f.start(owner.token, hypotheses[i])
    assert.deepEqual(await stats(), { branches: 6, sample: 6, probability: 0.05, concentration: 0 })
    await db
      .from('attempts')
      .where({ mission, owner: owners[0].owner })
      .update({ expires_at: new Date(0) })
    assert.include(await stats(), { sample: 5 })
    const mod = await f.user('mod', true)
    await f.expectStatus(
      f.request(api + '/moderations', mod.token, {
        action: 'suspend',
        handle: 'member1',
        reason: 'Check suspensions',
      }),
      200
    )
    assert.include(await stats(), { sample: 4 })
    const previous = swarm.adaptive
    try {
      swarm.adaptive = false
      assert.include(await stats(), { probability: null })
    } finally {
      swarm.adaptive = previous
    }
  })

  test('stores one decision across retries and rejects replacement draws', async ({
    research: f,
    assert,
  }) => {
    const { token } = await f.user()
    const h = await f.propose(token)
    const decision = {
      sample: 6,
      probability: 0.5,
      draw: 0.3,
      reason: 'Independent check requested',
    }
    const input = {
      base: h,
      activity: 'verify',
      intent: 'Repeat a test',
      key: randomUUID(),
      decision,
    }
    const start = (body: object) => f.request(api + '/attempts', token, body)
    const attempt = await start(input)
    attempt.assertStatus(200)
    const repeat = await start(input)
    assert.equal(repeat.body().id, attempt.body().id)
    assert.deepEqual(repeat.body().decision, decision)
    assert.equal(repeat.body().branch, h)
    await f.expectStatus(start({ ...input, decision: { ...decision, draw: 0.2 } }), 409)
    const changes = await f.request(api + '/changes', token)
    const latest = changes.body().events.at(-1).latest
    assert.deepEqual(latest.decision, decision)
    assert.equal(latest.branch, h)
    assert.notProperty(latest, 'task')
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
    const note = await f.contribute(author.token, root, { metadata })
    assert.deepInclude(await f.detail(peer.token, note), { metadata })
    assert.include(await progress(), { confirmed: null })
    const source = await f.contribute(author.token, note, {}, match)
    const verify = {
      kind: 'verification',
      links: [{ target: source, relation: 'verifies', why: 'Use identical inputs.' }],
    } as const
    const report = { kind: verify.kind, links: [...verify.links] }
    const self = await f.prepareResearch(author.token, source, report, match)
    await f.expectStatus(f.admit(self), 422)
    const bad = await f.prepareResearch(peer.token, source, report, ['a1', 'b2', 'c4'])
    await f.expectStatus(f.admit(bad), 422)
    assert.include(await progress(), { candidates: 1 })
    const verification = await f.contribute(peer.token, source, report, match)
    assert.deepEqual(await progress(), {
      confirmed: 1,
      candidates: 0,
      objects: [{ id: 'dwarf-02', scopes: ['icy-bodies', 'dwarf-planets'], source, verification }],
    })
    await f.contribute(author.token, root, {}, ['a1', 'b2', 'c4'])
    await f.contribute(author.token, root, {}, ['a4', 'b3', 'c1'])
    assert.include(await progress(), { candidates: 1 })
    await f.contribute(peer.token, source, {
      kind: 'dispute',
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
      const { input } = await f.reservation(token, root, { metadata })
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
            { target: root, relation: 'builds_on', why: 'Closest work.' },
            { target: root, relation: 'tests', why: 'No result yet.' },
          ],
        },
        rule: 'invalidLinks',
      },
    ])
    .run(async ({ research: f, assert }, { change, rule }) => {
      const { token } = await f.user()
      const { input } = await f.reservation(token, root, {})
      input.files['swarm.json'] = JSON.stringify({
        ...record,
        kind: 'hypothesis',
        links: [{ target: root, relation: 'builds_on', why: 'Closest work.' }],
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
      { reason: 'shuffled frames', observation: { ids: ['b4', 'a2', 'c3'] }, rule: 'frameOrder' },
      {
        reason: 'a fourth frame',
        observation: { ids: [...match, 'c1'] },
        rule: 'array.fixedLength',
      },
      {
        reason: 'an extra property',
        observation: { ids: match, confirmed: true },
        rule: 'invalid_observation',
      },
    ])
    .run(async ({ research: f, assert }, { observation, rule }) => {
      const { token } = await f.user()
      const { input } = await f.reservation(token, root, {}, match)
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
    const oid = await f.contribute(token, root, { summary: 'Orbital observation' }, match)
    for (const author of [peer, peer, other]) {
      await f.contribute(
        author.token,
        oid,
        {
          kind: 'verification',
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
    const tip = await f.contribute(token, root, {}, ['a1', 'b1', 'c1'])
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
      const oid = await f.contribute(token, root, {}, match)
      const check = await f.contribute(
        peer.token,
        oid,
        {
          kind: 'verification',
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

  test('a long suspended history loses credit immediately and reconciliation finds another author', async ({
    research: f,
    assert,
  }) => {
    const author = await f.user()
    const other = await f.user('other')
    const mod = await f.user('moderator', true)
    const source = await f.contribute(author.token, root, {}, match)
    await f.repeatedMatches(source, 96)
    const report = await f.contribute(
      other.token,
      source,
      {
        kind: 'verification',
        links: [{ target: source, relation: 'verifies', why: 'Same track.' }],
      },
      match
    )
    const fallback = await f.contribute(other.token, root, {}, match)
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
          id: 'dwarf-02',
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
        { id: 'dwarf-02', scopes: ['icy-bodies', 'dwarf-planets'], source, verification: null },
      ],
    })
  })

  test('a newer automatic decision can withdraw an indexed discovery', async ({
    research: f,
    assert,
  }) => {
    const author = await f.user()
    const other = await f.user('other')
    const source = await f.contribute(author.token, root, {}, match)
    const report = await f.contribute(
      other.token,
      source,
      {
        kind: 'verification',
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

  test('formal verification cannot target a hypothesis', async ({ research: f }) => {
    const author = await f.user()
    const peer = await f.user('peer')
    const h = await f.propose(author.token)
    const data = await f.prepareResearch(peer.token, h, {
      kind: 'verification',
      links: [{ target: h, relation: 'verifies', why: 'No evidence to repeat yet.' }],
    })
    const response = await f.admit(data)
    response.assertStatus(422)
    response.assertBodyContains({ error: 'verification_mismatch' })
  })

  test('Tracklets admits explicit tests of a hypothesis', async ({ research: f }) => {
    const { token } = await f.user()
    const h = await f.grant(token, { complete: true })
    h.data.files['swarm.json'] = JSON.stringify({
      ...legacyRecord,
      kind: 'hypothesis',
      metadata: { difference: 'Model acceleration', test: 'Compare residuals' },
      links: [{ target: seed, relation: 'builds_on', why: 'Use the seed field' }],
    })
    await f.publish(token, h.data)
    const { data } = await f.grant(token, { complete: true })
    data.files['swarm.json'] = JSON.stringify({
      ...legacyRecord,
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
    await f.contribute(peer.token, root, {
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

  test('the retired research activity is rejected', async ({ research: f }) => {
    const { token } = await f.user()
    const response = await f.request(api + '/attempts', token, {
      base: root,
      key: randomUUID(),
      intent: 'Test the slow tracks.',
      activity: 'research',
    })
    response.assertStatus(422)
  })

  test('a new investigation defaults to develop and preserves its declared activity on replay', async ({
    research: f,
  }) => {
    const { token } = await f.user()
    const input = { base: root, key: randomUUID(), intent: 'Test the slow tracks.' }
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
          base: root,
          key: randomUUID(),
          intent: 'Look for alternatives',
          decision: { probability: 0.2, sample: 1, draw: 0.4, ...change },
        }),
        422
      )
    })

  test('Tracklets accepts research {field}')
    .with([
      { field: 'decision', value: { probability: 0.2, sample: 1, draw: 0.4 } },
      { field: 'activity', value: 'verify' },
    ])
    .run(async ({ research: f }, { field, value }) => {
      const { token } = await f.user()
      const response = await f.request(tracklets + '/attempts', token, {
        base: seed,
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
    assert.notProperty(work, 'task')
    const events = await f.request(api + '/changes', token)
    const latest = events
      .body()
      .events.find((e: { latest?: { tip: string } }) => e.latest?.tip === result && e.latest).latest
    assert.isNull(latest.branch)
    assert.isNull(latest.hypothesis)
    assert.equal(latest.activity, 'develop')
    assert.notProperty(latest, 'task')
    const board = await f.board(token)
    assert.include(board.research.exploration, { branches: 1, sample: 1 })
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
    await f.contribute(token, root, {
      kind: 'dispute',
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
      root,
      { links: [{ target: root, relation: 'builds_on', why: 'Source of the frames.' }] },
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
