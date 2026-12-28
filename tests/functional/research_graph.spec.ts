import { test } from '@japa/runner'
import { existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import ResearchPilot, { api, match, mission } from '#tests/helpers/research'
import { api as tracklets } from '#tests/helpers/pilot'
import { participantOrigin, runParticipant } from '#tests/helpers/credentials'
import { registration } from '#tests/helpers/participant_cli'
import Papers from '#tests/helpers/citations'

test.group('Research graph', (group) => {
  group.each.setup(async ({ context }) => {
    context.research = new ResearchPilot(context.client)
    return context.research.setup()
  })

  test('filters multi-type publications with or without keywords before paging', async ({
    research: f,
    assert,
  }) => {
    const { token } = await f.user()
    const first = await f.contribute(token, null, {
      types: ['simulation', 'algorithm'],
      summary: 'A slow orbit.',
    })
    await f.contribute(token, null, { types: ['algorithm'], scope: 'planet-nine' })
    await f.contribute(token)
    const second = await f.contribute(token, null, { types: ['algorithm', 'failure'] })
    const filter = '/search?type=algorithm&scope=icy-bodies&sort=oldest'
    const page = await f.request(api + filter, token)
    page.assertStatus(200)
    assert.deepEqual(
      page.body().items.map((item: { oid: string }) => item.oid),
      [first, second]
    )
    const keyword = await f.request(api + filter + '&q=orbit', token)
    keyword.assertStatus(200)
    assert.lengthOf(keyword.body().items, 1)
    assert.equal(keyword.body().items[0].oid, first)
    const next = await f.request(api + filter + '&offset=1', token)
    next.assertStatus(200)
    assert.equal(next.body().items[0].oid, second)
  })

  test('gap alternatives cover open hypotheses while search intersects the same facts', async ({
    research: f,
    assert,
  }) => {
    const { token } = await f.user()
    const dormant = await f.propose(token)
    const active = await f.propose(token)
    const tested = await f.propose(token)
    await f.contribute(token, tested, {
      types: ['failure'],
      links: [{ target: tested, relation: 'tests', why: 'No signal.' }],
    })
    await f.start(token, active)
    const query = api + '/search?untested=true&inactive=true'
    const search = await f.request(query, token)
    search.assertStatus(200)
    assert.lengthOf(search.body().items, 1)
    assert.include(search.body().items[0], { oid: dormant })
    const union = await f.request(query + '&gaps=true', token)
    union.assertStatus(200)
    const facts = Object.fromEntries(
      union.body().items.map((row: { oid: string; gaps: string[] }) => [row.oid, row.gaps])
    )
    assert.deepEqual(facts, {
      [active]: ['untested'],
      [dormant]: ['untested', 'inactive'],
      [tested]: ['inactive'],
    })
  })

  test('default gaps include open hypotheses and exclude independently checked results', async ({
    research: f,
    assert,
  }) => {
    const { peer } = await f.setupConfirmedMatch()
    const none = await f.request(api + '/search?gaps=true', peer.token)
    none.assertBody({ items: [], next: null })
    const question = await f.propose(peer.token)
    const gap = await f.request(api + '/search?gaps=true', peer.token)
    gap.assertStatus(200)
    assert.lengthOf(gap.body().items, 1)
    assert.deepInclude(gap.body().items[0], { oid: question, gaps: ['untested', 'inactive'] })
  })

  test('the board and inactive filter both recognize a live verification', async ({
    research: f,
    assert,
  }) => {
    const { token } = await f.user()
    const peer = await f.user('peer')
    const h = await f.propose(token)
    const result = await f.contribute(token, h, {
      links: [{ target: h, relation: 'tests', why: 'Repeatable measurements.' }],
    })
    const check = await f.start(peer.token, result, 'verify')
    const reason = async () => {
      const { items } = await f.board(token)
      return items.find((item: { oid: string }) => item.oid === h).reason
    }
    const url = api + '/search?gaps=true&inactive=true'
    assert.equal(await reason(), 'Recent work')
    const busy = await f.request(url, token)
    busy.assertBody({ items: [], next: null })
    const branch = await f.request(api + '/branches/' + result, token)
    branch.assertStatus(200)
    assert.include(branch.body().active[0], { id: check.id, activity: 'verify' })
    await f.expectStatus(
      f.request(api + '/attempts/' + check.id + '/release', peer.token, {
        generation: check.generation,
      }),
      200
    )
    assert.equal(await reason(), 'No active researchers')
    const idle = await f.request(url, token)
    idle.assertStatus(200)
    assert.deepInclude(idle.body().items[0], { oid: h, gaps: ['inactive'] })
  })

  test('replication uses eligible independent checks and reacts to suspension', async ({
    research: f,
    assert,
  }) => {
    const { peer, source } = await f.setupConfirmedMatch()
    const mod = await f.user('mod', true)
    const before = await f.request(api + '/search?replicated=true', peer.token)
    before.assertStatus(200)
    assert.include(before.body().items[0], { oid: source, replicated: 1 })
    await f.moderate(mod.token, 'suspend', { handle: 'peer' })
    const after = await f.request(api + '/search?unverified=true', mod.token)
    after.assertStatus(200)
    assert.lengthOf(after.body().items, 1)
    assert.include(after.body().items[0], { oid: source, replicated: 0 })
  })

  test('a graph {$self} attributes each automatic measurement to its report')
    .with(['overview', 'walk'])
    .run(async ({ research: f, assert }, view) => {
      const { token } = await f.user('author')
      const peer = await f.user('peer')
      const { data: original } = await f.grant(token, { complete: true })
      await f.publish(token, original)
      const attempt = await f.attempt(peer.token, original.tip)
      const { data: followup } = await f.grant(peer.token, { attempt })
      followup.files['track.json'] = JSON.stringify({ ids: ['a', 'b', 'c', 'x'] })
      await f.publish(peer.token, followup)
      const path = view === 'overview' ? '/graph' : '/graph/' + original.tip
      const page = await f.request(tracklets + path, token)
      page.assertStatus(200)
      const nodes = Object.fromEntries(
        page.body().nodes.map((node: { oid: string }) => [node.oid, node])
      )
      assert.include(nodes[original.tip], { owner: 'author', outcome: 'passed', measured: 0 })
      assert.include(nodes[followup.tip], { owner: 'peer', outcome: 'failed', measured: 1 })
    })

  test('disputes and their targets are distinguishable in conflict results', async ({
    research: f,
    assert,
  }) => {
    const { token } = await f.user()
    const result = await f.contribute(token)
    const dependent = await f.contribute(token, result)
    const dispute = await f.contribute(token, null, f.dispute(result))
    const issues = await f.request(api + '/search?gaps=true&conflicting=true', token)
    issues.assertStatus(200)
    assert.sameMembers(
      issues.body().items.map((item: { oid: string }) => item.oid),
      [result, dispute, dependent]
    )
    const flagged = issues.body().items.find((item: { oid: string }) => item.oid === dependent)
    assert.include(flagged, { disputed: false, needsReview: true })
    assert.include(flagged.gaps, 'conflicting')
    const disputed = await f.request(api + '/search?disputed=true', token)
    disputed.assertStatus(200)
    assert.lengthOf(disputed.body().items, 1)
    assert.equal(disputed.body().items[0].oid, result)
  })

  test('a third hop is reached only at depth three', async ({ research: f, assert }) => {
    const { token, owner } = await f.user()
    const root = await f.propose(token)
    const [one, two, three] = await f.history(owner, root, 4)
    const path = api + '/graph/' + root + '?direction=descendants&depth='
    const near = await f.request(path + '2', token)
    near.assertStatus(200)
    assert.deepEqual(
      near.body().nodes.map((node: { oid: string }) => node.oid),
      [root, one, two]
    )
    const far = await f.request(path + '3', token)
    far.assertStatus(200)
    assert.lengthOf(far.body().nodes, 4)
    assert.include(far.body().nodes[3], { oid: three, depth: 3 })
  })

  test('a neighborhood retains parallel relations and shortest depths without revisiting a fork', async ({
    research: f,
    assert,
  }) => {
    const { token } = await f.user()
    const h = await f.propose(token)
    const left = await f.contribute(token, h, {
      links: [{ target: h, relation: 'tests', why: 'Same frames.' }],
    })
    const right = await f.propose(token, h)
    const joined = await f.contribute(token, left, {
      links: [{ target: right, relation: 'uses_data', why: 'Same data.' }],
    })
    const both = await f.request(api + '/graph/' + h + '?depth=3', token)
    both.assertStatus(200)
    const { nodes, edges, next, truncated } = both.body()
    assert.lengthOf(nodes, 4)
    assert.lengthOf(edges, 6)
    assert.deepInclude(edges, { source: h, dependent: left, relation: 'tests' })
    assert.deepInclude(edges, { source: h, dependent: left, relation: 'base' })
    assert.deepInclude(edges, { source: right, dependent: joined, relation: 'uses_data' })
    assert.include(nodes[0], { oid: h, branch: h, depth: 0 })
    assert.isString(nodes[0].created)
    assert.include(nodes[3], { oid: joined, branch: h, depth: 2 })
    assert.isNull(next)
    assert.isFalse(truncated)
    const ancestors = await f.request(
      api + '/graph/' + joined + '?direction=ancestors&relation=base&depth=2',
      token
    )
    ancestors.assertStatus(200)
    assert.deepEqual(
      ancestors.body().nodes.map((node: { oid: string }) => node.oid),
      [joined, left, h]
    )
    assert.lengthOf(ancestors.body().edges, 2)
    const descendants = await f.request(api + '/graph/' + left + '?direction=descendants', token)
    descendants.assertStatus(200)
    assert.deepEqual(
      descendants.body().nodes.map((node: { oid: string }) => node.oid),
      [left, joined]
    )
  })

  test('chronological branch history shows its own hypothesis, failures, open work and checks', async ({
    research: f,
    assert,
  }) => {
    const { token } = await f.user()
    const h = await f.propose(token)
    const failure = await f.contribute(token, h, {
      types: ['failure'],
      links: [{ target: h, relation: 'tests', why: 'Too faint.' }],
    })
    const fork = await f.propose(token, failure)
    const external = await f.contribute(token, fork, {
      links: [{ target: h, relation: 'tests', why: 'Use the alternative method.' }],
    })
    const live = await f.start(token, failure)
    const response = await f.request(api + '/branches/' + failure, token)
    response.assertStatus(200)
    const { branch, hypothesis, counts, items, active } = response.body()
    assert.equal(branch, h)
    assert.equal(hypothesis, items[0].summary)
    assert.include(counts, { reports: 2, tests: 2, failures: 1, corrections: 0 })
    assert.equal(items[1].oid, failure)
    assert.include(items[1].gaps, 'unverified')
    assert.include(active[0], { id: live.id, tip: failure })
    assert.notInclude(response.text(), fork)
    assert.notInclude(response.text(), external)
  })

  test('a comparison preserves request order and distinguishes shared sources from parallel links', async ({
    research: f,
    assert,
  }) => {
    const { token } = await f.user()
    const h = await f.propose(token)
    const solo = await f.contribute(token)
    const first = await f.contribute(token, h, {
      links: [
        { target: h, relation: 'tests', why: 'Use the hypothesis.' },
        { target: solo, relation: 'uses_data', why: 'Input.' },
      ],
      metadata: { method: 'Stack exposures' },
    })
    const second = await f.contribute(token, h)
    const objection = await f.contribute(token, null, f.dispute(first))
    const reply = await f.request(api + '/compare?oids[]=' + second + '&oids[]=' + first, token)
    reply.assertStatus(200)
    const { items, sharedSources } = reply.body()
    assert.equal(items[0].oid, second)
    assert.include(items[1], { oid: first, disputed: true, method: 'Stack exposures' })
    assert.include(items[1].reviews[0], { oid: objection, relation: 'refutes' })
    assert.sameMembers(items[1].sources, [h, solo])
    assert.deepEqual(sharedSources, [h])
    assert.isString(items[1].inputDigest)
    assert.notProperty(items[1], 'extension')
  })

  test('a branch shows the newest four live investigations and signals more work', async ({
    research: f,
    assert,
  }) => {
    const { token } = await f.user()
    const root = await f.contribute(token, null, {
      types: ['hypothesis'],
      summary: 'Long ' + '\u0001'.repeat(470),
      metadata: { difference: 'Mask motion', test: 'Measure it' },
    })
    const live: string[] = []
    for (let i = 0; i < 4; i++) {
      const peer = await f.user('peer' + i)
      const attempt = await f.request(api + '/attempts', peer.token, {
        key: 'branch-investigation-' + i,
        base: root,
        activity: 'develop',
        intent: '星"'.repeat(120),
      })
      attempt.assertStatus(200)
      live.unshift(attempt.body().id)
    }
    const url = api + '/branches/' + root
    const full = await f.request(url, token)
    full.assertStatus(200)
    assert.isAtMost(Buffer.byteLength(full.text()), 12288)
    assert.equal(full.body().items[0].oid, root)
    assert.isFalse(full.body().moreActive)
    assert.deepEqual(
      full.body().active.map((item: { id: string }) => item.id),
      live
    )
    const newest = await f.start(token, root)
    const extra = await f.request(url, token)
    extra.assertStatus(200)
    assert.isTrue(extra.body().moreActive)
    assert.deepEqual(
      extra.body().active.map((item: { id: string }) => item.id),
      [newest.id, ...live.slice(0, 3)]
    )
  })

  test('comparison distinguishes a declared check from the detector outcome', async ({
    research: f,
    assert,
  }) => {
    const { token } = await f.user()
    const source = await f.contribute(token, null, {}, match)
    const finding = await f.contribute(token, source, f.finding(source, 'signal', 'challenges'))
    const url = api + '/compare?oids[]=' + source + '&oids[]=' + finding
    const reply = await f.request(url, token)
    reply.assertStatus(200)
    const [original, check] = reply.body().items
    assert.include(original, { oid: source, outcome: 'passed', declaredOutcome: null })
    assert.include(check, {
      oid: finding,
      method: 'stack',
      declaredOutcome: 'challenges',
      outcome: 'unscored',
    })
  })

  test('a verification shares input and method hashes but carries a distinct report', async ({
    research: f,
    assert,
  }) => {
    const { peer, source, verification } = await f.setupConfirmedMatch()
    const url = api + '/compare?oids[]=' + source + '&oids[]=' + verification
    const reply = await f.request(url, peer.token)
    reply.assertStatus(200)
    const [original, repeat] = reply.body().items
    assert.deepEqual(original.inputs, repeat.inputs)
    assert.deepEqual(Object.keys(original.inputs), ['observation.json'])
    assert.isString(original.methodDigest)
    assert.equal(original.methodDigest, repeat.methodDigest)
    assert.notEqual(original.inputDigest, repeat.inputDigest)
  })

  test('comparison previews keep an objection ahead of recent independent checks', async ({
    research: f,
    assert,
  }) => {
    const { token } = await f.user()
    const source = await f.contribute(token, null, {}, match)
    const objection = await f.contribute(token, null, f.dispute(source))
    const repeat = async (name: string) => {
      const peer = await f.user(name)
      return f.contribute(
        peer.token,
        source,
        {
          types: ['verification'],
          links: [{ target: source, relation: 'verifies', why: 'Same frames.' }],
        },
        match
      )
    }
    const first = await repeat('first')
    const second = await repeat('second')
    const url = api + '/compare?oids[]=' + source + '&oids[]=' + first
    const full = await f.request(url, token)
    full.assertStatus(200)
    assert.isFalse(full.body().items[0].moreReviews)
    assert.deepEqual(
      full.body().items[0].reviews.map((item: { oid: string }) => item.oid),
      [objection, second, first]
    )
    const third = await repeat('third')
    const extra = await f.request(url, token)
    extra.assertStatus(200)
    assert.isTrue(extra.body().items[0].moreReviews)
    assert.deepEqual(
      extra.body().items[0].reviews.map((item: { oid: string }) => item.oid),
      [objection, third, second]
    )
  })

  test('walks cannot cross a hidden bridge or disclose a hidden source', async ({
    research: f,
    assert,
  }) => {
    const { token } = await f.user()
    const mod = await f.user('mod', true)
    const top = await f.propose(token)
    const bridge = await f.contribute(token, top)
    const child = await f.contribute(token, bridge)
    await f.moderate(mod.token, 'restrict', { oid: bridge })
    const walk = await f.request(api + '/graph/' + top + '?depth=3', token)
    walk.assertStatus(200)
    assert.notInclude(walk.text(), child)
    assert.isEmpty(walk.body().edges)
    const overview = await f.request(api + '/graph', token)
    overview.assertStatus(200)
    assert.lengthOf(overview.body().nodes, 2)
    assert.isEmpty(overview.body().edges)
    const compare = await f.request(api + '/compare?oids[]=' + top + '&oids[]=' + child, token)
    compare.assertStatus(200)
    assert.notInclude(compare.text(), bridge)
    await f.moderate(mod.token, 'restrict', { oid: top })
    const history = await f.request(api + '/branches/' + child, token)
    history.assertStatus(200)
    assert.isNull(history.body().branch)
    assert.isNull(history.body().hypothesis)
    assert.notInclude(history.text(), top)
    const isolated = await f.request(api + '/graph/' + child, token)
    isolated.assertStatus(200)
    assert.isNull(isolated.body().nodes[0].branch)
    assert.notInclude(isolated.text(), top)
  })

  test('a restricted contribution is unavailable to {$self}')
    .with(['graph', 'branches', 'compare'])
    .run(async ({ research: f }, tool) => {
      const { token } = await f.user()
      const mod = await f.user('mod', true)
      const hidden = await f.propose(token)
      const visible = await f.contribute(token)
      await f.moderate(mod.token, 'restrict', { oid: hidden })
      const path =
        tool === 'compare'
          ? '/compare?oids[]=' + visible + '&oids[]=' + hidden
          : '/' + tool + '/' + hidden
      await f.expectStatus(f.request(api + path, token), 404)
    })

  test('a token without contribution access cannot read {$self}')
    .with(['/graph', '/graph/' + 'a'.repeat(40), '/branches/' + 'a'.repeat(40), '/compare'])
    .run(async ({ research: f }, path) => {
      const { owner } = await f.user()
      const { token } = await f.token(owner, ['moderate'])
      await f.expectStatus(f.request(api + path, token), 403)
    })

  test('a walk with {total} links returns exactly 128 and flags only omitted links')
    .with([
      { total: 128, truncated: false },
      { total: 260, truncated: true },
    ])
    .run(async ({ research: f, assert }, { total, truncated }) => {
      const { token, top } = await f.setupWideFork({ results: total - 4 })
      const edges: string[] = []
      const nodes: string[] = []
      const endpoints = new Set([top])
      let next: number | null = 0
      do {
        const page = await f.request(api + '/graph/' + top + '?depth=3&offset=' + next, token)
        page.assertStatus(200)
        assert.isAtMost(Buffer.byteLength(page.text()), 12288)
        assert.equal(page.body().truncated, truncated)
        for (const { oid } of page.body().nodes) nodes.push(oid)
        for (const edge of page.body().edges) {
          assert.equal(edge.source, top)
          endpoints.add(edge.dependent)
          edges.push(edge.dependent + edge.relation)
        }
        if (page.body().next !== null) assert.isAbove(page.body().next, next)
        next = page.body().next
      } while (next !== null && nodes.length <= 129)
      assert.isNull(next)
      assert.lengthOf(edges, 128)
      assert.equal(new Set(edges).size, 128)
      assert.sameMembers(nodes, [...endpoints])
    })

  test('matching OIDs in another mission cannot add records to {$self}')
    .with(['overview', 'walk', 'branch', 'compare', 'gaps'])
    .run(async ({ research: f, assert }, tool) => {
      const { token } = await f.user()
      const first = await f.propose(token)
      const other = await f.contribute(token)
      const papers = new Papers(f, token)
      await papers.publish(token, 'Foreign root', undefined, 'mosaic', first)
      const foreign = await papers.publish(token, 'Foreign dependent', first, 'mosaic')
      await papers.publish(token, 'Foreign review', foreign, 'mosaic', other)
      const paths: Record<string, string> = {
        overview: '/graph',
        walk: '/graph/' + first + '?depth=3',
        branch: '/branches/' + first,
        compare: '/compare?oids[]=' + first + '&oids[]=' + other,
        gaps: '/search?gaps=true',
      }
      const response = await f.request(api + paths[tool], token)
      response.assertStatus(200)
      assert.include(response.text(), first)
      assert.notInclude(response.text(), 'Foreign')
      assert.notInclude(response.text(), foreign)
      if (tool === 'compare')
        await f.expectStatus(
          f.request(api + '/compare?oids[]=' + first + '&oids[]=' + foreign, token),
          404
        )
    })

  test('long summaries preserve order and complete pages on {$self}')
    .with(['overview', 'walk', 'branch', 'compare'])
    .run(async ({ research: f, assert }, tool) => {
      const { token } = await f.user()
      const summary = 'Long ' + '\u0001'.repeat(470)
      const h = await f.contribute(token, null, {
        types: ['hypothesis'],
        summary,
        metadata: { difference: 'Mask motion', test: 'Measure it' },
      })
      const ids = [h]
      for (let i = 0; i < 6; i++) ids.push(await f.contribute(token, h, { summary }))
      const selected = ids.slice(1, 5)
      const queries: Record<string, [string, string[]]> = {
        overview: ['/graph', ids.toReversed()],
        walk: ['/graph/' + h, [h, ...ids.slice(1).sort()]],
        branch: ['/branches/' + h, ids],
        compare: ['/compare?oids[]=' + selected.join('&oids[]='), selected],
      }
      const [path, expected] = queries[tool]
      const found: string[] = []
      const edges: string[] = []
      let next: number | null = 0
      do {
        const url = api + path + (path.includes('?') ? '&' : '?') + 'offset=' + next
        const reply = await f.request(url, token)
        reply.assertStatus(200)
        assert.isAtMost(Buffer.byteLength(reply.text()), 12288)
        const page = reply.body()
        for (const row of page.nodes ?? page.items) found.push(row.oid)
        for (const edge of page.edges ?? []) {
          assert.equal(edge.source, h)
          edges.push(edge.dependent)
        }
        if (page.next !== null) assert.isAbove(page.next, next)
        next = page.next
      } while (next !== null && found.length <= expected.length)
      assert.isNull(next)
      assert.deepEqual(found, expected)
      if (path.startsWith('/graph')) assert.sameMembers(edges, ids.slice(1))
    })

  test('a graph walk rejects {$self}')
    .with([
      'depth=0',
      'depth=4',
      'depth=1.5',
      'direction=sideways',
      'relation=unknown',
      'offset=-1',
    ])
    .run(async ({ research: f }, query) => {
      const { token } = await f.user()
      await f.expectStatus(f.request(api + '/graph/' + 'a'.repeat(40) + '?' + query, token), 422)
    })

  test('search rejects {$self}')
    .with([
      'scope=not-a-goal',
      'type=result',
      'sort=popular',
      'untested=maybe',
      'offset=1.5',
      'mission=other',
    ])
    .run(async ({ research: f }, query) => {
      const { token } = await f.user()
      await f.expectStatus(f.request(api + '/search?' + query, token), 422)
    })

  test('comparison rejects {reason}')
    .with([
      { reason: 'one ID', ids: ['a'] },
      { reason: 'repeated IDs', ids: ['a', 'a'] },
      { reason: 'malformed IDs', ids: ['a', 'z'] },
      { reason: 'more than four IDs', ids: ['a', 'b', 'c', 'd', 'e'] },
    ])
    .run(async ({ research: f }, { ids }) => {
      const { token } = await f.user()
      const query = ids.map((id) => id.repeat(40)).join('&oids[]=')
      await f.expectStatus(f.request(api + '/compare?oids[]=' + query, token), 422)
    })

  test('an agent can explore through the installed CLI while keeping the original draw and VM asleep', async ({
    research: f,
    assert,
    cleanup,
  }) => {
    const home = mkdtempSync(join(realpathSync(tmpdir()), 'graph-participant-'))
    cleanup(() => rmSync(home, { recursive: true, force: true }))
    const { token } = await f.user()
    const identity = await f.request('/api/v1/tokens/current', token)
    const info = await f.request(api, token)
    info.assertStatus(200)
    const workspace = registration(
      join(home, '.local/state/openswarm'),
      participantOrigin(),
      identity.body().owner,
      info.body()
    )
    const h = await f.propose(token)
    const result = await f.contribute(token, h, { types: ['algorithm', 'analysis'] })
    const cli = async (...args: string[]) => {
      const { stdout } = await runParticipant(home, token, mission, args)
      return JSON.parse(stdout)
    }
    workspace.readInstructions(identity.body().agent)
    const decision = await cli('decide')
    const page = await cli(
      'search',
      '--scope',
      'icy-bodies',
      '--type',
      'algorithm',
      '--sort',
      'oldest'
    )
    assert.equal(page.items[0].oid, result)
    const gaps = await cli('gaps', '--untested')
    assert.equal(gaps.items[0].oid, h)
    const overview = await cli('graph')
    assert.equal(overview.nodes[0].oid, result)
    const walk = await cli(
      'graph',
      h,
      '--direction',
      'descendants',
      '--relation',
      'base',
      '--depth',
      '2'
    )
    assert.deepInclude(walk.edges, { source: h, dependent: result, relation: 'base' })
    const history = await cli('branch', result)
    assert.equal(history.branch, h)
    const comparison = await cli('compare', h, result)
    assert.include(comparison.items[0], { oid: h, branch: h })
    assert.include(comparison.items[1], { oid: result, branch: h })
    const refresh = await cli('decide', '--key', decision.key)
    assert.deepEqual(refresh.decision, decision.decision)
    assert.isFalse(existsSync(workspace.vm))
  })
})
