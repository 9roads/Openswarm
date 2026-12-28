import { test } from '@japa/runner'
import ResearchPilot, { api, match, otherTrack } from '#tests/helpers/research'
import { digest } from '#lib/protocol'
import type { CandidateDetail } from '#types/neptune'
import CandidateInvestigations from '#missions/neptune/candidate_investigations'
import { checks } from '#missions/neptune/neptune_validator'

const path = '/m/neptune/candidates'

test.group('Neptune candidate investigations', (group) => {
  group.each.setup(async ({ context }) => {
    context.research = new ResearchPilot(context.client)
    return context.research.setup()
  })

  test('published tracks get separate checklists even when they fail the simulation', async ({
    research: f,
    client,
    assert,
  }) => {
    const author = await f.user()
    const first = await f.contribute(author.token, null, {}, match)
    const second = await f.contribute(
      author.token,
      null,
      {},
      {
        ...match,
        measurements: match.measurements.map((p) => ({ ...p, kind: 'prediction' as const })),
      }
    )
    const note = await f.contribute(author.token)
    const list = await client.get(path)
    list.assertStatus(200)
    assert.deepEqual(
      list.body().items.map((i: CandidateDetail) => i.source),
      [second, first]
    )
    const board = await f.board(author.token)
    assert.equal(board.research.progress.candidates, 1)
    assert.lengthOf(board.research.openChecks, 2)
    assert.deepEqual(board.research.rechecks, [])
    assert.include(board.research.evidence, 'research.rechecks')
    assert.deepEqual(board.research.openChecks[0].open, checks)
    const unknown = await client.get(path + '/' + note).header('accept', 'application/json')
    unknown.assertStatus(404)
    const data = await f.prepareResearch(author.token, note, f.finding(note))
    await f.expectStatus(f.admit(data), 422)
  })

  test('independent tracks share one discovery and account history across branches', async ({
    research: f,
    client,
    assert,
  }) => {
    const a = await f.user()
    const b = await f.user('brian')
    const mod = await f.user('moderator', true)
    const source = await f.contribute(a.token, null, {}, match)
    const scope = 'planet-nine'
    const member = await f.contribute(b.token, null, { ...f.joinDiscovery(source), scope }, match)
    const list = await client.get(path)
    assert.lengthOf(list.body().items, 1)
    assert.include(list.body().items[0], { source, observationCount: 2 })
    const read = async (): Promise<CandidateDetail> => {
      const response = await client.get(path + '/' + member)
      response.assertStatus(200)
      return response.body()
    }
    await f.contribute(a.token, source, f.finding(source))
    const second = await f.contribute(a.token, member, {
      ...f.finding(member, 'signal', 'supports', 'fit'),
      scope,
    })
    const single = await read()
    assert.equal(single.source, source)
    assert.deepEqual(
      single.observations.map((o) => o.source),
      [source, member]
    )
    assert.include(single.observations[1], {
      scope,
      owner: 'brian',
      why: 'Positions agree across three visits.',
    })
    assert.include(single.checks[0], { supporters: 1, reports: 2, status: 'supported' })
    assert.include(single.history[0], { observation: member, oid: second, current: true })
    assert.include(single.history[1], { observation: source, current: false })
    await f.contribute(b.token, source, f.finding(source))
    const corroborated = await read()
    assert.equal(corroborated.checks[0].status, 'corroborated')
    await f.contribute(a.token, member, { ...f.finding(member, 'signal', 'challenges'), scope })
    const { research } = await f.board(a.token)
    assert.lengthOf(research.openChecks, 1)
    assert.include(research.openChecks[0], { source, observationCount: 2 })
    assert.deepEqual(research.openChecks[0].disputed, ['signal'])
    await f.moderate(mod.token, 'restrict', { oid: member })
    const hidden = await client.get(path + '/' + member).header('accept', 'application/json')
    hidden.assertStatus(404)
    const remaining = await client.get(path + '/' + source)
    assert.equal(remaining.body().observationCount, 1)
    assert.notInclude(JSON.stringify(remaining.body()), member)
    assert.equal(remaining.body().checks[0].status, 'supported')
  })

  test('peers can corroborate different observations and a challenge reopens the discovery', async ({
    research: f,
    client,
    assert,
  }) => {
    const a = await f.user()
    const b = await f.user('brian')
    const peers = [await f.user('left'), await f.user('right')]
    const source = await f.contribute(a.token, null, {}, match)
    const member = await f.contribute(b.token, null, f.joinDiscovery(source), match)
    for (const [i, peer] of peers.entries()) {
      const target = i ? member : source
      for (const check of checks.slice(0, -1)) {
        await f.contribute(
          peer.token,
          target,
          f.finding(target, check, 'supports', i ? 'fit' : 'stack')
        )
      }
      await f.contribute(
        peer.token,
        target,
        {
          types: ['verification'],
          metadata: {
            check: 'reproduction',
            outcome: 'supports',
            method: 'original',
            measurement: 'Recovered path.',
          },
          links: [{ target, relation: 'verifies', why: 'Same input files.' }],
        },
        match
      )
    }
    const ready = await client.get(path + '/' + source)
    assert.isTrue(ready.body().ready)
    const board = await f.board(a.token)
    assert.isEmpty(board.research.openChecks)
    const service = new CandidateInvestigations()
    const page = await service.checklist('neptune', '0'.repeat(40), 3, peers[0].owner)
    assert.equal(page.rechecks[0].discovery, source)
    await f.contribute(a.token, member, f.finding(member, 'reproduction', 'challenges'))
    const reopened = await client.get(path + '/' + source)
    assert.isFalse(reopened.body().ready)
    assert.equal(reopened.body().checks.at(-1).status, 'disputed')
    const mod = await f.user('moderator', true)
    await f.moderate(mod.token, 'restrict', { oid: source })
    const hidden = await client.get(path + '/' + member).header('accept', 'application/json')
    hidden.assertStatus(404)
    const list = await client.get(path)
    assert.isEmpty(list.body().items)
  })

  test('a recheck leaves the observation choice to the agent and records the exact peer track', async ({
    research: f,
    client,
    assert,
  }) => {
    const author = await f.user()
    const peer = await f.user('reader')
    const discovery = await f.contribute(author.token, null, {}, match)
    const scope = 'planet-nine'
    const field = otherTrack.field
    const member = await f.contribute(
      peer.token,
      null,
      { ...f.joinDiscovery(discovery, field), scope },
      otherTrack
    )
    for (const handle of ['left', 'right']) {
      const verifier = await f.user(handle)
      await f.contribute(
        verifier.token,
        discovery,
        {
          types: ['verification'],
          metadata: {
            check: 'reproduction',
            outcome: 'supports',
            method: 'original',
            measurement: 'Recovered path.',
          },
          links: [{ target: discovery, relation: 'verifies', why: 'Same input files.' }],
        },
        match
      )
    }
    const service = new CandidateInvestigations()
    const { rechecks } = await service.checklist('neptune', '0'.repeat(40), 3, author.owner)
    assert.deepEqual(rechecks, [
      {
        discovery,
        check: 'reproduction',
        status: 'corroborated',
        supporters: 2,
        observationCount: 2,
      },
    ])
    const detail = await client.get(path + '/' + rechecks[0].discovery)
    const { observations }: CandidateDetail = detail.body()
    const target = observations.find((o) => o.owner === 'reader')!
    assert.include(target, { source: member, field, scope })
    const report = await f.contribute(
      author.token,
      target.source,
      {
        types: ['verification'],
        scope: target.scope,
        metadata: {
          check: 'reproduction',
          outcome: 'supports',
          method: 'rerun',
          measurement: 'Recovered path.',
        },
        links: [
          {
            target: target.source,
            relation: 'verifies',
            why: 'Repeated a peer observation from a different branch.',
          },
        ],
      },
      otherTrack
    )
    const updated = await client.get(path + '/' + discovery + '?check=reproduction')
    assert.include(updated.body().history[0], { observation: member, oid: report })

    const mod = await f.user('moderator', true)
    await f.moderate(mod.token, 'restrict', { oid: member })
    const restricted = await service.checklist('neptune', '0'.repeat(40), 3, author.owner)
    assert.isEmpty(restricted.rechecks)
  })

  test('a cross-scope objection gives the reviewer the scope of the challenged finding', async ({
    research: f,
    assert,
  }) => {
    const author = await f.user()
    const peer = await f.user('reader')
    const reviewer = await f.user('reviewer')
    const source = await f.contribute(author.token, null, {}, match)
    const scope = 'planet-nine'
    const member = await f.contribute(
      peer.token,
      null,
      { ...f.joinDiscovery(source), scope },
      match
    )
    const finding = await f.contribute(peer.token, member, { ...f.finding(member), scope })
    const objection = await f.contribute(author.token, member, { ...f.dispute(finding), scope })
    const board = await f.board(reviewer.token)
    const { pending } = board.research.openChecks[0]
    assert.deepEqual(pending, { finding, objection, scope })
    await f.contribute(reviewer.token, pending.objection, {
      ...f.decision(pending.finding, pending.objection),
      scope: pending.scope,
    })
    const after = await f.board(reviewer.token)
    assert.deepEqual(after.research.openChecks[0].supported, ['signal'])
  })

  test('inspection hides a restricted discovery without dropping other metadata or paged links', async ({
    research: f,
    assert,
  }) => {
    const author = await f.user()
    const mod = await f.user('moderator', true)
    const source = await f.contribute(author.token, null, {}, match)
    const member = await f.contribute(author.token, null, f.joinDiscovery(source), match)
    const inspect = async () => {
      const reply = await f.request(api + '/contributions/' + member + '?links=1', author.token)
      reply.assertStatus(200)
      return reply.body()
    }
    const before = await inspect()
    assert.equal(before.metadata.discovery, source)
    await f.moderate(mod.token, 'restrict', { oid: source })
    const after = await inspect()
    assert.deepEqual(after.metadata, { fields: [match.field] })
    assert.notInclude(JSON.stringify(after), source)
  })

  test('observation pages keep the evidence filter and a disputed member blocks readiness', async ({
    research: f,
    client,
    assert,
  }) => {
    const author = await f.user()
    const peer = await f.user('reader')
    const source = await f.contribute(author.token, null, {}, match)
    const members = []
    for (let i = 0; i < 8; i++)
      members.push(await f.contribute(peer.token, null, f.joinDiscovery(source), match))
    await f.contribute(author.token, members[0], f.finding(members[0], 'motion'))
    await f.contribute(author.token, source, f.finding(source))
    const read = async (query: string): Promise<CandidateDetail> => {
      const response = await client.get(path + '/' + source + query)
      response.assertStatus(200)
      return response.body()
    }
    const first = await read('?check=motion')
    assert.equal(first.nextObservations, 8)
    assert.lengthOf(first.observations, 8)
    assert.equal(first.observations[0].source, source)
    assert.lengthOf(first.history, 1)
    assert.equal(first.history[0].observation, members[0])
    const last = await read('?check=motion&observationOffset=8')
    assert.isNull(last.nextObservations)
    assert.lengthOf(last.observations, 1)
    assert.equal(last.observations[0].source, members[0])
    assert.deepEqual(last.history, first.history)
    await f.contribute(author.token, members[0], f.dispute(members[0]))
    const disputed = await read('')
    assert.isTrue(disputed.review)
    const board = await f.board(author.token)
    assert.isEmpty(board.research.openChecks)
  })

  test('membership requires a complete observation and a direct citation to a discovery', async ({
    research: f,
  }) => {
    const author = await f.user()
    const source = await f.contribute(author.token, null, {}, match)
    const member = await f.contribute(author.token, null, f.joinDiscovery(source), match)
    const note = await f.contribute(author.token)
    for (const target of [member, note]) {
      const reader = await f.user('reader' + target.slice(0, 6))
      const data = await f.prepareResearch(reader.token, null, f.joinDiscovery(target), match)
      await f.expectStatus(f.admit(data), 422)
    }
    const data = await f.prepareResearch(
      author.token,
      null,
      f.joinDiscovery(source),
      match,
      true,
      {}
    )
    await f.expectStatus(f.admit(data), 422)
    const link = f.joinDiscovery(source)
    const invalid = [
      { change: { ...link, links: [] }, track: match },
      { change: f.joinDiscovery('short'), track: match },
      { change: link, track: undefined },
      {
        change: { ...link, metadata: { ...f.finding(source).metadata, discovery: source } },
        track: undefined,
      },
    ]
    for (const [i, { change, track }] of invalid.entries()) {
      const reader = await f.user('invalid' + i)
      const { input } = await f.reservation(reader.token, null, change, track)
      await f.expectStatus(f.request(api + '/transfers', reader.token, input), 422)
    }
  })

  test('two accounts with different methods corroborate, a challenge reopens, and history survives a revision', async ({
    research: f,
    client,
    assert,
  }) => {
    const a = await f.user()
    const b = await f.user('brian')
    const c = await f.user('carol')
    const mod = await f.user('moderator', true)
    const source = await f.contribute(a.token, null, {}, match)
    const read = async (): Promise<CandidateDetail> => {
      const response = await client.get(path + '/' + source)
      response.assertStatus(200)
      return response.body()
    }
    await f.contribute(a.token, source, f.finding(source))
    const otherDevice = await f.token(a.owner)
    await f.contribute(otherDevice.token, source, f.finding(source, 'signal', 'supports', 'PSF'))
    await f.contribute(b.token, source, f.finding(source, 'signal', 'supports', ' psF '))
    const sameMethod = await read()
    assert.include(sameMethod.checks[0], { status: 'supported', supporters: 2, reports: 3 })
    await f.contribute(b.token, source, f.finding(source))
    const corroborated = await read()
    assert.equal(corroborated.checks[0].status, 'corroborated')
    const challenge = await f.contribute(c.token, source, f.finding(source, 'signal', 'challenges'))
    const challenged = await read()
    assert.equal(challenged.checks[0].status, 'disputed')
    const board = await f.board(a.token)
    assert.deepEqual(board.research.openChecks[0].disputed, ['signal'])
    const revision = await f.contribute(
      c.token,
      source,
      f.finding(source, 'signal', 'inconclusive')
    )
    const report = await read()
    assert.equal(report.checks[0].status, 'corroborated')
    assert.deepInclude(report.history[0], { oid: revision, current: true })
    assert.deepInclude(report.history[1], { oid: challenge, current: false })
    await f.moderate(mod.token, 'restrict', { oid: revision })
    const reopened = await read()
    assert.equal(reopened.checks[0].status, 'disputed')
    await f.moderate(mod.token, 'suspend', { handle: 'carol' })
    const suspended = await read()
    assert.equal(suspended.checks[0].status, 'corroborated')
    assert.notInclude(JSON.stringify(suspended), challenge)
    await f.moderate(mod.token, 'restrict', { oid: source })
    const hidden = await client.get(path + '/' + source).header('accept', 'application/json')
    hidden.assertStatus(404)
    const restricted = await f.board(a.token)
    assert.isEmpty(restricted.research.openChecks)
  })

  test('a simulation confirmation leaves checks open and only a fully corroborated track is ready', async ({
    research: f,
    client,
    assert,
  }) => {
    const author = await f.user()
    const peers = await Promise.all([f.user('left'), f.user('right')])
    const source = await f.contribute(author.token, null, {}, match)
    for (const [i, peer] of peers.entries()) {
      await f.contribute(
        peer.token,
        source,
        {
          types: ['verification'],
          metadata: {
            check: 'reproduction',
            outcome: 'supports',
            method: 'original',
            measurement: 'Recovered the same path.',
          },
          links: [{ target: source, relation: 'verifies', why: 'Same procedure and images.' }],
        },
        match
      )
      if (!i) {
        const { research } = await f.board(author.token)
        assert.equal(research.progress.confirmed, 1)
        assert.deepEqual(research.openChecks[0].supported, ['reproduction'])
      }
    }
    // Only reproduction is corroborated. Select a successful draw for each
    // authenticated reader, including a second device of the author.
    for (const reader of [author, await f.token(author.owner), peers[0]]) {
      const current = await f.board(reader.token)
      const pivot = digest(reader.agent + ':' + current.cursor).slice(0, 40)
      let offset = 0
      while (Number.parseInt(digest('recheck:' + pivot + ':' + offset).slice(0, 8), 16) % 5)
        offset++
      const { research } = await f.board(reader.token, offset)
      if (reader.owner === author.owner) assert.isEmpty(research.rechecks)
      else
        assert.deepEqual(research.rechecks, [
          {
            discovery: source,
            check: 'reproduction',
            status: 'corroborated',
            supporters: 2,
            observationCount: 1,
          },
        ])
    }
    for (const [i, peer] of peers.entries()) {
      for (const check of checks.slice(0, -1))
        await f.contribute(
          peer.token,
          source,
          f.finding(source, check, 'supports', i ? 'fit' : 'stack')
        )
    }
    const response = await client.get(path + '/' + source)
    const page = response.body()
    assert.isTrue(page.ready)
    assert.equal(page.next, 8)
    const next = await client.get(path + '/' + source + '?offset=8')
    const filtered = await client.get(path + '/' + source + '?check=reproduction')
    assert.lengthOf(filtered.body().history, 2)
    assert.deepEqual(filtered.body().checks, page.checks)
    const last = next.body()
    assert.lengthOf(last.history, 4)
    assert.deepEqual(last.checks, page.checks)
    const ready = await f.board(author.token)
    assert.isEmpty(ready.research.openChecks)
    const service = new CandidateInvestigations()
    // Fixed reader/cursor pivot with two distinct successful draws.
    const first = await service.checklist('neptune', '0'.repeat(40), 3, author.owner)
    const second = await service.checklist('neptune', '0'.repeat(40), 18, author.owner)
    assert.isEmpty(first.openChecks)
    assert.lengthOf(first.rechecks, 1)
    assert.equal(first.rechecks[0].discovery, source)
    assert.notEqual(first.rechecks[0].check, second.rechecks[0].check)
    await f.contribute(author.token, source, f.finding(source, 'orbit', 'challenges'))
    const reopened = await client.get(path + '/' + source)
    assert.isFalse(reopened.body().ready)
  })

  test('occasional rechecks preserve open work and use only current corroborating evidence', async ({
    research: f,
    assert,
  }) => {
    const a = await f.user()
    const b = await f.user('peer')
    const c = await f.user('third')
    const mod = await f.user('moderator', true)
    const source = await f.contribute(a.token, null, {}, match)
    await f.contribute(b.token, null, {}, match)
    await f.contribute(c.token, null, {}, match)
    const service = new CandidateInvestigations()
    // A fixed pivot makes offset 3 a hit and offset 0 a miss.
    const sample = (offset = 3) => service.checklist('neptune', '0'.repeat(40), offset, a.owner)
    await f.contribute(a.token, source, f.finding(source))
    await f.contribute(b.token, source, f.finding(source, 'signal', 'supports', ' STACK '))
    const duplicate = await sample()
    assert.isEmpty(duplicate.rechecks)
    const report = await f.contribute(
      b.token,
      source,
      f.finding(source, 'signal', 'supports', 'PSF')
    )
    await f.contribute(c.token, source, f.finding(source))
    const hit = await sample()
    const miss = await sample(0)
    assert.isEmpty(miss.rechecks)
    assert.lengthOf(hit.openChecks, 3)
    assert.sameDeepMembers(hit.openChecks, miss.openChecks)
    assert.deepEqual(hit.rechecks, [
      {
        discovery: source,
        check: 'signal',
        status: 'corroborated',
        supporters: 3,
        observationCount: 1,
      },
    ])
    assert.deepEqual(await sample(), hit)
    await f.contribute(c.token, source, f.finding(source, 'signal', 'challenges'))
    const disputed = await sample()
    assert.isEmpty(disputed.rechecks)
    assert.deepEqual(disputed.openChecks.find((item) => item.source === source)?.disputed, [
      'signal',
    ])
    await f.contribute(c.token, source, f.finding(source, 'signal', 'inconclusive'))
    const revised = await sample()
    assert.equal(revised.rechecks[0].supporters, 2)
    await f.moderate(mod.token, 'restrict', { oid: report })
    const restricted = await sample()
    assert.isEmpty(restricted.rechecks)
    await f.moderate(mod.token, 'restore', { oid: report })
    await f.contribute(c.token, null, f.dispute(source))
    const flagged = await sample()
    assert.isEmpty(flagged.rechecks)
    assert.notInclude(JSON.stringify(flagged), source)
  })

  test('rechecks weight each corroborated question across tracks by current supporting accounts', async ({
    research: f,
    assert,
  }) => {
    const people = await Promise.all(['alice', 'bob', 'carol', 'dana'].map((name) => f.user(name)))
    const [first, second] = [
      await f.contribute(people[0].token, null, {}, match),
      await f.contribute(people[1].token, null, {}, match),
    ].sort()
    for (const [i, person] of people.entries()) {
      const method = i % 2 ? 'fit' : 'stack'
      await f.contribute(person.token, first, f.finding(first, 'signal', 'supports', method))
      if (i < 2) {
        await f.contribute(person.token, first, f.finding(first, 'motion', 'supports', method))
        await f.contribute(person.token, second, f.finding(second, 'signal', 'supports', method))
      }
    }
    const service = new CandidateInvestigations()
    const pick = async (offset: number) => {
      const page = await service.checklist('neptune', '0'.repeat(40), offset, people[0].owner)
      assert.lengthOf(page.rechecks, 1)
      return page.rechecks[0]
    }
    // In source/question order the weights 1/2, 1/4, 1/2 give 40%, 20%, 40%.
    // Fixed draws land at 36.37%, 50.28%, 66.34%, independent of the actual OIDs.
    assert.include(await pick(18), { discovery: first, check: 'motion', supporters: 2 })
    assert.include(await pick(17), { discovery: first, check: 'signal', supporters: 4 })
    assert.include(await pick(28), { discovery: second, check: 'signal', supporters: 2 })
    for (const person of people.slice(2))
      await f.contribute(person.token, first, f.finding(first, 'motion'))
    // Now 25%, 25%, 50%. The same draws move to the next questions.
    assert.include(await pick(18), { discovery: first, check: 'signal' })
    assert.include(await pick(17), { discovery: second, check: 'signal' })
  })

  test('a contested report stays in the history and cannot corroborate a check', async ({
    research: f,
    client,
    assert,
  }) => {
    const author = await f.user()
    const peer = await f.user('peer')
    const mod = await f.user('moderator', true)
    const source = await f.contribute(author.token, null, {}, match)
    const finding = await f.contribute(peer.token, source, f.finding(source))
    await f.contribute(author.token, source, {
      types: ['dispute'],
      links: [{ target: finding, relation: 'refutes', why: 'Coincident hot pixel.' }],
    })
    const response = await client.get(path + '/' + source)
    assert.include(response.body().checks[0], { supporters: 0, status: 'disputed' })
    assert.isTrue(response.body().history[0].flagged)
    await f.moderate(mod.token, 'resolve', { oid: finding })
    const after = await client.get(path + '/' + source)
    assert.equal(after.body().checks[0].status, 'supported')
  })

  test('a repost cannot clear an objection and an independent decision can be challenged', async ({
    research: f,
    client,
    assert,
  }) => {
    const author = await f.user()
    const peer = await f.user('peer')
    const verifier = await f.user('verifier')
    const mod = await f.user('moderator', true)
    const source = await f.contribute(author.token, null, {}, match)
    const read = async (): Promise<CandidateDetail> => {
      const response = await client.get(path + '/' + source)
      response.assertStatus(200)
      return response.body()
    }
    const status = async () => {
      const current = await read()
      return current.checks[0].status
    }
    const finding = await f.contribute(peer.token, source, f.finding(source))
    await f.contribute(author.token, source, f.finding(source, 'signal', 'supports', 'photometry'))
    const objection = await f.contribute(author.token, source, f.dispute(finding))
    await f.contribute(peer.token, source, {
      ...f.finding(source),
      summary: 'Same data, new title.',
    })
    assert.equal(await status(), 'disputed')
    const board = await f.board(verifier.token)
    assert.deepEqual(board.research.openChecks[0].pending, {
      finding,
      objection,
      scope: 'icy-bodies',
    })
    const review = f.decision(finding, objection)
    for (const token of [author.token, peer.token]) {
      const data = await f.prepareResearch(token, objection, review)
      await f.expectStatus(f.admit(data), 422)
    }
    for (const change of [
      { ...review, scope: 'planet-nine' },
      { ...review, activity: 'develop' as const },
      f.decision(source, objection),
      f.decision(finding, source),
    ]) {
      const data = await f.prepareResearch(verifier.token, objection, change)
      await f.expectStatus(f.admit(data), 422)
    }
    await f.contribute(verifier.token, objection, f.decision(finding, objection, 'inconclusive'))
    assert.equal(await status(), 'disputed')
    const resolution = await f.contribute(verifier.token, objection, review)
    const after = await read()
    assert.equal(after.checks[0].status, 'corroborated')
    assert.deepEqual(after.history.find((h) => h.oid === finding)?.objection, {
      oid: objection,
      resolution,
      decision: 'rejected',
      challenged: false,
    })
    await f.moderate(mod.token, 'restrict', { oid: resolution })
    const hidden = await read()
    assert.equal(hidden.checks[0].status, 'disputed')
    assert.notInclude(JSON.stringify(hidden), resolution)
    await f.moderate(mod.token, 'restore', { oid: resolution })
    await f.contribute(author.token, source, f.dispute(resolution))
    assert.equal(await status(), 'disputed')
    const retry = await f.prepareResearch(verifier.token, objection, review)
    await f.expectStatus(f.admit(retry), 422)
    const other = await f.user('other')
    await f.contribute(other.token, objection, f.decision(finding, objection, 'upheld'))
    const upheld = await read()
    assert.include(upheld.checks[0], { status: 'supported', supporters: 1 })
    assert.isTrue(upheld.history[0].excluded)
    const fresh = f.finding(source)
    fresh.metadata.measurement = 'Masked refit across 8 frames yields a peak of 5.2.'
    await f.contribute(peer.token, source, fresh)
    assert.equal(await status(), 'corroborated')
    await f.contribute(author.token, source, f.dispute(finding))
    assert.equal(await status(), 'disputed')
  })

  test('resolutions require independent evidence for each specific open objection', async ({
    research: f,
    assert,
  }) => {
    const a = await f.user()
    const b = await f.user('peer')
    const c = await f.user('verifier')
    const source = await f.contribute(a.token, null, {}, match)
    const finding = await f.contribute(b.token, source, f.finding(source))
    const first = await f.contribute(a.token, source, f.dispute(finding))
    const second = await f.contribute(a.token, source, f.dispute(finding))
    const review = f.decision(finding, first)
    for (const change of [
      { ...review, metadata: { ...review.metadata, measurement: ' ' } },
      { ...review, metadata: { ...review.metadata, resolution: 'approved' } },
      { ...review, metadata: { ...review.metadata, check: 'signal' } },
      { ...review, links: review.links.slice(0, 1) },
    ]) {
      const { input } = await f.reservation(c.token, first, change)
      await f.expectStatus(f.request(api + '/transfers', c.token, input), 422)
    }
    await f.contribute(c.token, first, review)
    const board = await f.board(a.token)
    assert.deepEqual(board.research.openChecks[0].pending, {
      finding,
      objection: second,
      scope: 'icy-bodies',
    })
    const d = await f.user('reviewer')
    const duplicate = await f.prepareResearch(d.token, first, review)
    await f.expectStatus(f.admit(duplicate), 422)
    await f.contribute(d.token, second, f.decision(finding, second))
    const cleared = await f.board(a.token)
    assert.deepEqual(cleared.research.openChecks[0].supported, ['signal'])
    assert.notProperty(cleared.research.openChecks[0], 'pending')
  })

  test('two agents cannot reserve competing resolutions for the same objection', async ({
    research: f,
    assert,
  }) => {
    const a = await f.user()
    const b = await f.user('peer')
    const source = await f.contribute(a.token, null, {}, match)
    const finding = await f.contribute(b.token, source, f.finding(source))
    const objection = await f.contribute(a.token, source, f.dispute(finding))
    const pending = await Promise.all(
      ['upheld', 'rejected'].map(async (outcome) => {
        const verifier = await f.user(outcome)
        return f.prepareResearch(verifier.token, objection, f.decision(finding, objection, outcome))
      })
    )
    const results = await Promise.all(pending.map((p) => f.admit(p)))
    assert.sameMembers(
      results.map((response) => response.status()),
      [200, 422]
    )
  })

  test('the board skips a full page of flagged tracks before sampling and rotates by offset', async ({
    research: f,
    assert,
  }) => {
    const a = await f.user()
    const b = await f.user('peer')
    const tracks = []
    for (let i = 0; i < 10; i++) tracks.push(await f.contribute(a.token, null, {}, match))
    const first = await f.board(a.token)
    const next = await f.board(a.token, 8)
    const ids = (items: CandidateDetail[]) => items.map((item) => item.source)
    assert.lengthOf(
      new Set([...ids(first.research.openChecks), ...ids(next.research.openChecks)]),
      6
    )
    tracks.sort()
    for (const target of tracks.slice(0, 9)) await f.contribute(b.token, null, f.dispute(target))
    const service = new CandidateInvestigations()
    const { openChecks: remaining } = await service.checklist('neptune', '0'.repeat(40), 0, a.owner)
    assert.deepEqual(
      remaining.map((item) => item.source),
      [tracks[9]]
    )
  })

  test('checklist evidence stays in scope, and negative peer reports cannot claim benchmark credit', async ({
    research: f,
    client,
    assert,
  }) => {
    const author = await f.user()
    const peer = await f.user('peer')
    const source = await f.contribute(author.token, null, {}, match)
    const wrong = await f.prepareResearch(peer.token, source, {
      ...f.finding(source),
      scope: 'planet-nine',
    })
    await f.expectStatus(f.admit(wrong), 422)
    const self = await f.prepareResearch(
      author.token,
      source,
      f.finding(source, 'reproduction', 'inconclusive')
    )
    await f.expectStatus(f.admit(self), 422)
    await f.contribute(peer.token, source, f.finding(source, 'reproduction', 'challenges'))
    const board = await f.board(author.token)
    assert.equal(board.research.progress.confirmed, 0)
    assert.deepEqual(board.research.openChecks[0].disputed, ['reproduction'])
    for (const query of [
      '?mission=pack',
      '?offset=-1',
      '?observationOffset=-1',
      '?check=invalid',
    ]) {
      const bad = await client.get(path + '/' + source + query).header('accept', 'application/json')
      bad.assertStatus(422)
    }
  })

  test('rejects invalid check metadata, ambiguous targets and fabricated reproductions', async ({
    research: f,
  }) => {
    const { token } = await f.user()
    const source = await f.contribute(token, null, {}, match)
    const finding = f.finding(source)
    let index = 0
    for (const change of [
      { ...finding, metadata: { ...finding.metadata, check: 'score' } },
      { ...finding, metadata: { ...finding.metadata, outcome: 'confirmed' } },
      { ...finding, metadata: { ...finding.metadata, measurement: ' ' } },
      { ...finding, links: [] },
      { ...finding, links: [...finding.links, ...f.finding(await f.contribute(token)).links] },
      f.finding(source, 'reproduction'),
    ]) {
      const reader = await f.user('reader' + index++)
      const { input } = await f.reservation(reader.token, source, change)
      await f.expectStatus(f.request(api + '/transfers', reader.token, input), 422)
    }
  })
})
