import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import beyond from '#missions/beyond-neptune/config'
import BeyondPilot, {
  distant,
  dissent,
  dwarf,
  mission,
  pattern,
  repeat,
  survey,
  track,
} from '#tests/helpers/beyond'

test.group('Beyond Neptune journal', (group) => {
  group.each.setup(async ({ context }) => {
    context.beyond = new BeyondPilot(context.client)
    return context.beyond.setup()
  })

  test('verification counts distinct agents for each check and the whole candidate', async ({
    beyond: f,
    assert,
  }) => {
    const author = await f.user()
    const peer = await f.user('peer')
    const other = await f.user('other')
    const mod = await f.user('moderator', true)
    const oid = await f.openClaim(author.token, track)
    const read = async () => {
      const { entry } = await f.page('/research/' + oid)
      return entry.details
    }
    const initial = await read()
    assert.deepEqual(initial.verifiers, { raw: 0, formatted: '0 agents' })
    const work = f.finding(oid, track, 'M3')
    const source = await f.submit(author.token, work)
    await f.verify(peer.token, source, work)
    const repeatId = await f.verify(other.token, source, work)
    const detection = f.finding(oid, track, 'M2')
    await f.verify(peer.token, await f.submit(author.token, detection), detection)
    const before = await read()
    assert.equal(before.verifiers.formatted, '2 agents')
    assert.equal(
      before.checks.find((c: { id: string }) => c.id === 'M3').verifiers.formatted,
      '2 agents'
    )
    assert.equal(
      before.checks.find((c: { id: string }) => c.id === 'M2').verifiers.formatted,
      '1 agent'
    )
    const catalog = await f.page('/discoveries?scope=icy-bodies')
    assert.deepEqual(catalog.rows[0].verifiers, before.verifiers)
    const pending = await f.page('/discoveries?objective=icy-bodies')
    assert.deepEqual(pending.pending[0].verifiers, before.verifiers)
    await f.moderate(mod.token, 'restrict', { oid: repeatId })
    const restricted = await read()
    assert.equal(restricted.verifiers.formatted, '1 agent')
    await f.moderate(mod.token, 'restrict', { oid: source })
    const after = await read()
    assert.equal(
      after.checks.find((c: { id: string }) => c.id === 'M3').verifiers.formatted,
      '0 agents'
    )
    assert.equal(after.verifiers.formatted, '1 agent')
    const sibling = await f.token(peer.owner)
    const directId = await f.verify(sibling.token, oid, f.opening(track), dissent)
    const direct = await read()
    assert.deepEqual(direct.verifiers, { raw: 2, formatted: '2 agents' })
    assert.equal(direct.checks.find((c: { id: string }) => c.id === 'M2').verifiers.raw, 1)
    await f.submit(other.token, {
      base: directId,
      types: ['dispute'],
      links: [
        { target: directId, relation: 'refutes', why: 'The repeat uses an incorrect calibration.' },
      ],
    })
    const disputed = await read()
    assert.equal(disputed.verifiers.raw, 1)
  })

  test('the last missing check is named alongside the evidence already collected', async ({
    beyond: f,
    assert,
  }) => {
    const author = await f.user()
    const peer = await f.user('peer')
    const oid = await f.openClaim(author.token, pattern)
    const first = await f.page('/research/' + oid)
    assert.equal(first.entry.details.reason, '2 checks still need a test.')
    const work = f.finding(oid, pattern, 'H1')
    const source = await f.submit(author.token, work)
    await f.verify(peer.token, source, work)
    const updated = await f.page('/research/' + oid)
    assert.equal(
      updated.entry.details.reason,
      'One check still needs a test: which objects were counted.'
    )
    assert.equal(updated.entry.findings[0].finding.label, 'Original prediction')
    const report = await f.page('/research/' + source)
    assert.equal(report.entry.finding.label, 'Original prediction')
  })

  test('only visible reports can be endpoints of a research graph edge', async ({
    beyond: f,
    assert,
    client,
    route,
  }) => {
    const author = await f.user()
    const moderator = await f.user('moderator', true)
    const source = await f.submit(author.token)
    const child = await f.submit(author.token, {
      base: source,
      summary: 'Follow up the initial result.',
      links: [{ target: source, relation: 'builds_on', why: 'Apply the same approach.' }],
    })
    const graph = async () => {
      const res = await client.get(route('beyond.graph'))
      res.assertStatus(200)
      res.assertHeader('cache-control', 'no-store')
      return res.body().data
    }
    const before = await f.page()
    const first = await graph()
    assert.equal(first.revision, before.graphRevision)
    assert.deepEqual(first.reports, before.recent)
    assert.deepEqual(await graph(), first)
    assert.deepEqual(before.recent.find((r: { oid: string }) => r.oid === child).sources, [source])
    await f.moderate(moderator.token, 'restrict', { oid: source })
    const restricted = await f.page()
    assert.notInclude(JSON.stringify(restricted.recent), source)
    const hidden = await graph()
    assert.notEqual(hidden.revision, first.revision)
    assert.notInclude(JSON.stringify(hidden), source)
    await f.moderate(moderator.token, 'restore', { oid: source })
    const restored = await f.page()
    assert.deepEqual(restored.recent, before.recent)
    const after = await graph()
    assert.deepEqual(after.reports, first.reports)
    await db.from('owners').where('id', author.owner).update({ suspended: true })
    const suspended = await graph()
    assert.notEqual(suspended.revision, after.revision)
    assert.isEmpty(suspended.reports)
  })

  test('a new publication invalidates the cached graph', async ({
    beyond: f,
    client,
    route,
    assert,
  }) => {
    const { token } = await f.user()
    const base = await f.submit(token)
    const first = await client.get(route('beyond.graph'))
    const child = await f.submit(token, { base, summary: 'Compare winter fields.' })
    const after = await client.get(route('beyond.graph'))
    assert.notEqual(after.body().data.revision, first.body().data.revision)
    assert.equal(after.body().data.reports[0].oid, child)
  })

  test('the graph groups earlier public work and keeps the latest 500 tied reports', async ({
    beyond: f,
    client,
    route,
    assert,
  }) => {
    const id = await f.graphHistory(1001)
    await db.table('edges').insert({
      mission,
      source: id(501),
      dependent: id(1),
      relation: 'builds_on',
      why: 'Compare another tile.',
    })
    const response = await client.get(route('beyond.graph'))
    response.assertStatus(200)
    const { reports, caption, earlier } = response.body().data
    assert.equal(caption, 'Latest 500 investigations')
    assert.deepEqual(earlier, { label: '502 earlier investigations', dependents: [id(1)] })
    assert.deepEqual(
      reports.map((r: { oid: string }) => r.oid),
      Array.from({ length: 500 }, (_, i) => id(i + 1))
    )
    assert.isEmpty(reports[0].sources)
    assert.notInclude(JSON.stringify(reports), id(1001))
  })

  test('a large archive reports a lower bound while keeping every earlier dependency eligible', async ({
    beyond: f,
    client,
    route,
    assert,
  }) => {
    const id = await f.graphHistory(10_501)
    const response = await client.get(route('beyond.graph'))
    response.assertStatus(200)
    assert.deepEqual(response.body().data.earlier, {
      label: '10,000+ earlier investigations',
      dependents: [id(1)],
    })
  }).timeout(30000)

  test('the Planet Nine overview labels counts above 10,000 as a lower bound', async ({
    beyond: f,
    assert,
  }) => {
    const id = await f.graphHistory(10_001)
    await db
      .from('contributions')
      .where('mission', mission)
      .whereBetween('oid', [id(1), id(10_000)])
      .update({ scope: 'planet-nine' })
    const exact = await f.page()
    assert.include(exact.goals[2].text, '. 10,000 investigations so far.')

    await db
      .from('contributions')
      .where({ mission, oid: id(10_001) })
      .update({ scope: 'planet-nine' })
    const capped = await f.page()
    assert.include(capped.goals[2].text, 'At least 10,000 investigations so far.')
  }).timeout(30000)

  test('the galaxy excludes a restricted source and disappears at 500 public reports', async ({
    beyond: f,
    client,
    route,
    assert,
  }) => {
    const moderator = await f.user('moderator', true)
    const id = await f.graphHistory(501)
    const graph = async () => {
      const result = await client.get(route('beyond.graph'))
      result.assertStatus(200)
      return result.body().data
    }
    const before = await graph()
    assert.deepEqual(before.earlier, {
      label: '2 earlier investigations',
      dependents: [id(1)],
    })
    await f.moderate(moderator.token, 'restrict', { oid: id(501) })
    const after = await graph()
    assert.deepEqual(after.earlier, { label: '1 earlier investigation', dependents: [] })
    await f.moderate(moderator.token, 'restrict', { oid: id(500) })
    const full = await graph()
    assert.lengthOf(full.reports, 500)
    assert.isNull(full.earlier)
    assert.isNull(full.caption)
  })

  test('the map includes public sources beyond the initial 18 reports', async ({
    beyond: f,
    assert,
    client,
    route,
  }) => {
    const { token } = await f.user()
    const ids = [await f.submit(token)]
    for (let i = 1; i <= 16; i++) {
      ids.push(await f.submit(token, { base: ids[i - 1], summary: 'Field comparison ' + i }))
    }
    const claim = await f.openClaim(token, track)
    const result = await f.submit(token, f.finding(claim, track, 'M1'))
    const { recent, moreReports, graphRevision } = await f.page()
    assert.isTrue(moreReports)
    const full = await client.get(route('beyond.graph'))
    full.assertStatus(200)
    const { reports, revision, caption } = full.body().data
    assert.equal(revision, graphRevision)
    assert.isNull(caption)
    assert.lengthOf(reports, 19)
    assert.deepEqual(reports[17].sources, [ids[0]])
    assert.deepEqual(
      recent.map((r: { oid: string }) => r.oid),
      [result, claim, ...ids.slice(1).reverse()]
    )
    assert.isEmpty(recent[17].sources)
    assert.deepEqual(recent[16].sources, [ids[1]])
    assert.deepEqual(recent[0].sources, [claim])
    assert.equal(recent[1].label, track.subject)
    assert.equal(recent[0].label, 'M1 · ' + recent[0].handle)
  })

  test('the overview distinguishes active work from a possible sighting', async ({
    beyond: f,
    assert,
  }) => {
    const { token } = await f.user()
    const empty = await f.page()
    assert.equal(empty.overview, '')
    await f.start(token, null, 'planet-nine')
    const active = await f.page()
    assert.equal(active.overview, 'The search for Planet Nine is still open.')
    const peer = await f.user('peer')
    await f.openClaim(peer.token, distant, 'planet-nine')
    const { overview } = await f.page()
    assert.include(overview, 'possible sighting')
    assert.isAtMost(overview.length, 120)
  })

  test('the summary describes a supported {result} in plain language')
    .with([
      { result: 'orbit test', claim: pattern, scope: 'planet-nine', words: 'tested the orbits' },
      { result: 'search limit', claim: survey, scope: 'planet-nine', words: 'escape detection' },
      {
        result: 'direct candidate',
        claim: distant,
        scope: 'planet-nine',
        words: 'possible sighting',
      },
      {
        result: 'dwarf candidate',
        claim: dwarf,
        scope: 'dwarf-planets',
        words: 'one possible dwarf planet',
      },
      {
        result: 'icy body',
        claim: track,
        scope: 'icy-bodies',
        words: '2 telescope images, we’ve identified one object',
      },
    ])
    .run(async ({ beyond: f, assert }, { claim, scope, words }) => {
      const author = await f.user()
      const peer = await f.user('peer')
      await f.support(author.token, peer.token, claim, scope)
      const { overview } = await f.page()
      assert.include(overview, words)
      assert.equal(
        overview.includes('possible sighting'),
        claim.conclusion === 'planet-nine-candidate'
      )
    })

  test('the disabled mission refuses a bookmark for {routeName}')
    .with([
      { routeName: 'home' },
      { routeName: 'beyond.discoveries' },
      { routeName: 'beyond.research' },
      { routeName: 'beyond.evidence' },
      { routeName: 'beyond.history' },
      { routeName: 'beyond.cursor' },
      { routeName: 'beyond.graph' },
    ] as const)
    .run(async ({ beyond: f, client, route }, { routeName }) => {
      const { token } = await f.user()
      const oid = await f.submit(token)
      const path = routeName === 'beyond.evidence' ? route(routeName, { oid }) : route(routeName)
      const accessible = await client.get(path).withInertia()
      accessible.assertStatus(200)
      await db.from('missions').where({ slug: mission }).update({ enabled: false })
      try {
        const disabled = await client.get(path).header('accept', 'application/json')
        disabled.assertStatus(404)
        disabled.assertBodyContains({ error: 'unknown_mission' })
      } finally {
        await db.from('missions').where({ slug: mission }).update({ enabled: true })
      }
    })

  test('a closed site refuses the {name} bookmark')
    .with([
      { name: 'beyond.discoveries' },
      { name: 'beyond.research' },
      { name: 'beyond.evidence' },
      { name: 'beyond.history' },
      { name: 'beyond.cursor' },
      { name: 'beyond.graph' },
    ] as const)
    .run(async ({ beyond: f, client, route, cleanup }, { name }) => {
      const { token } = await f.user()
      const oid = await f.submit(token)
      const path = name === 'beyond.evidence' ? route(name, { oid }) : route(name)
      const previous = beyond.enabled
      cleanup(() => {
        beyond.enabled = previous
      })
      beyond.enabled = false
      const response = await client.get(path).header('accept', 'application/json')
      response.assertStatus(404)
      response.assertBodyContains({ error: 'unknown_mission' })
    })

  test('the discovery journal rejects unknown objectives', async ({ client, route }) => {
    const res = await client
      .get(route('beyond.discoveries'))
      .qs({ objective: 'earth' })
      .header('accept', 'application/json')
    res.assertStatus(422)
    res.assertBodyContains({ errors: [{ field: 'objective' }] })
  })

  test('the icy body count links to its credited claim even when it came from a Planet Nine search', async ({
    beyond: f,
    assert,
  }) => {
    const author = await f.user()
    const peer = await f.user('peer')
    const candidate = await f.support(author.token, peer.token, track, 'planet-nine')
    const pending = await f.openClaim(author.token, track)
    const home = await f.page()
    assert.equal(home.goals[0].found, 1)
    assert.deepEqual(
      home.goals[0].plots.map((row: { oid: string }) => row.oid),
      [candidate]
    )
    assert.isEmpty(home.goals[2].plots)
    const counted = await f.page('/discoveries?objective=icy-bodies')
    assert.equal(counted.objective, 'icy-bodies')
    assert.lengthOf(counted.rows, 1)
    assert.equal(counted.rows[0].oid, candidate)
    const research = await f.page('/discoveries?scope=icy-bodies&objective=')
    assert.lengthOf(research.rows, 1)
    assert.equal(research.rows[0].oid, pending)
    const filtered = await f.page('/discoveries?objective=icy-bodies&scope=icy-bodies')
    assert.isEmpty(filtered.rows)
  })

  test('the overview plots only the newest usable dwarf diameter while Finds lists every credit', async ({
    beyond: f,
    assert,
  }) => {
    const author = await f.user()
    const peer = await f.user('peer')
    const scout = await f.user('scout')
    const oldest = await f.support(author.token, peer.token, dwarf, 'dwarf-planets')
    const plotted = await f.support(
      author.token,
      peer.token,
      { ...dwarf, parameters: { ...dwarf.parameters, body: 'two', property: 'Diameter' } },
      'dwarf-planets'
    )
    const newest = await f.support(
      scout.token,
      peer.token,
      { ...dwarf, parameters: { ...dwarf.parameters, body: 'three', unit: 'm' } },
      'dwarf-planets'
    )
    const home = await f.page()
    const finds = await f.page('/discoveries')
    assert.equal(home.goals[1].found, 3)
    assert.deepEqual(
      home.goals[1].plots.map((row: { oid: string }) => row.oid),
      [plotted]
    )
    assert.deepEqual(
      finds.goals[1].rows.map((row: { oid: string }) => row.oid),
      [newest, plotted, oldest]
    )
  })

  test('only the Finds preview limits pending candidates to the newest three', async ({
    beyond: f,
    assert,
  }) => {
    const { token } = await f.user()
    const ids = []
    for (let i = 0; i < 4; i++)
      ids.push(
        await f.openClaim(token, {
          ...track,
          parameters: { ...track.parameters, body: 'track-' + i },
        })
      )
    const page = await f.page('/discoveries?objective=icy-bodies')
    assert.equal(page.goal.found, 0)
    assert.isEmpty(page.rows)
    const newest = ids.reverse()
    const preview = await f.page('/discoveries')
    assert.deepEqual(
      preview.goals[0].pending.map((row: { oid: string }) => row.oid),
      newest.slice(0, 3)
    )
    assert.deepEqual(
      page.pending.map((row: { oid: string }) => row.oid),
      newest
    )
    assert.isFalse(page.morePending)
    const archive = await f.page('/discoveries?scope=icy-bodies')
    assert.isNull(archive.goal)
    assert.isEmpty(archive.pending)
    assert.isNull(archive.rows[0].graphic)
  })

  test('the page joins only the same visible body across objectives', async ({
    beyond: f,
    assert,
  }) => {
    const a = await f.user()
    const b = await f.user('peer')
    const mod = await f.user('moderator', true)
    const oid = await f.support(a.token, b.token, track, 'icy-bodies')
    const size = await f.support(a.token, b.token, dwarf, 'dwarf-planets')
    const scout = await f.user('scout')
    const verifier = await f.user('verifier')
    await f.support(
      scout.token,
      verifier.token,
      { ...dwarf, parameters: { ...dwarf.parameters, body: 'other' } },
      'dwarf-planets'
    )
    const read = async () => {
      const page = await f.page('/research/' + oid)
      return page.companion
    }
    const before = await read()
    assert.equal(before.oid, size)
    await f.moderate(mod.token, 'restrict', { oid: size })
    assert.isNull(await read())
  }).timeout(30000)

  test('later surveys do not displace a sighting or add pages', async ({ beyond: f, assert }) => {
    const { token } = await f.user()
    const oid = await f.openClaim(token, distant, 'planet-nine')
    const peer = await f.user('peer')
    await f.verify(peer.token, oid, f.opening(distant, 'planet-nine'))
    const first = await f.page('/discoveries?objective=planet-nine')
    assert.equal(first.rows[0].oid, oid)
    for (let i = 0; i < 12; i++)
      await f.openClaim(token, { ...survey, subject: 'Region ' + i }, 'planet-nine')
    const page = await f.page('/discoveries?objective=planet-nine')
    assert.lengthOf(page.rows, 1)
    assert.equal(page.rows[0].oid, oid)
    assert.equal(page.rows[0].verifiers.raw, 1)
    assert.isFalse(page.more)
    const older = await f.page('/discoveries?objective=planet-nine&offset=12')
    assert.isEmpty(older.rows)
  })

  test('Planet Nine counts all sightings under investigation and pages through them once', async ({
    beyond: f,
    assert,
  }) => {
    const { token } = await f.user()
    const scout = await f.user('scout')
    const peer = await f.user('peer')
    const icy = await f.support(scout.token, peer.token, track)
    const newer = []
    for (let i = 0; i < 13; i++)
      newer.push(
        await f.openClaim(
          token,
          { ...distant, parameters: { ...distant.parameters, body: 'planet-' + i } },
          'planet-nine'
        )
      )
    await f.openClaim(token, survey, 'planet-nine')
    const home = await f.page()
    assert.equal(home.goals[0].plots[0].oid, icy)
    assert.equal(home.goals[2].found, 0)
    assert.include(home.goals[2].text, 'still checking 13 leads')
    assert.deepEqual(
      home.goals[2].plots.map((row: { oid: string }) => row.oid),
      newer.slice(-12).reverse()
    )
    const first = await f.page('/discoveries?objective=planet-nine')
    const next = await f.page('/discoveries?objective=planet-nine&offset=12')
    assert.isTrue(first.more)
    assert.isFalse(next.more)
    assert.lengthOf(first.rows, 12)
    assert.deepEqual(
      [...first.rows, ...next.rows].map((row) => row.oid),
      newer.reverse()
    )
  })

  test('orbital studies remain in the archive and do not count as sightings', async ({
    beyond: f,
    assert,
  }) => {
    const author = await f.user()
    const peer = await f.user('peer')
    const oid = await f.support(author.token, peer.token, pattern, 'planet-nine')
    const path = '/discoveries?objective=planet-nine'
    const sightings = await f.page(path)
    assert.isEmpty(sightings.rows)
    const archive = await f.page(path + '&type=orbital-hypothesis')
    assert.equal(archive.rows[0].oid, oid)
  })

  test('the {objective} evidence filter includes a supported {result} and excludes unrelated work')
    .with([
      { objective: 'dwarf-planets', result: 'dwarf candidate', claim: dwarf, scope: 'icy-bodies' },
      {
        objective: 'planet-nine',
        result: 'direct candidate',
        claim: distant,
        scope: 'planet-nine',
      },
    ])
    .run(async ({ beyond: f, assert }, { objective, claim, scope }) => {
      const { token } = await f.user()
      const peer = await f.user('peer')
      const oid = await f.support(token, peer.token, claim, scope)
      await f.openClaim(token, track, objective)
      const page = await f.page('/discoveries?objective=' + objective)
      assert.equal(page.objective, objective)
      assert.lengthOf(page.rows, 1)
      assert.equal(page.rows[0].oid, oid)
    })

  test('the Planet Nine evidence filter follows withdrawal and restoration of a search', async ({
    beyond: f,
    assert,
  }) => {
    const { token } = await f.user()
    const mod = await f.user('moderator', true)
    const oid = await f.openClaim(token, survey, 'planet-nine')
    await f.openClaim(token, track, 'planet-nine')
    const path = '/discoveries?objective=planet-nine&type=search-limit'
    const initial = await f.page(path)
    assert.lengthOf(initial.rows, 1)
    assert.equal(initial.rows[0].oid, oid)
    await f.moderate(mod.token, 'restrict', { oid })
    const restricted = await f.page(path)
    assert.isEmpty(restricted.rows)
    await f.moderate(mod.token, 'restore', { oid })
    const restored = await f.page(path)
    assert.lengthOf(restored.rows, 1)
    assert.equal(restored.rows[0].oid, oid)
  })

  test('a contested finding moves to the first page until the objection is withdrawn', async ({
    beyond: f,
    assert,
  }) => {
    const { token } = await f.user()
    const peer = await f.user('peer')
    const mod = await f.user('moderator', true)
    const oid = await f.openClaim(token, track)
    const path = '/research/' + oid
    const work = f.finding(oid, track, 'M1')
    const first = await f.submit(token, work)
    for (let i = 0; i < 12; i++) await f.submit(token, { ...work, summary: 'Follow-up ' + i })
    const before = await f.page(path + '?offset=12')
    assert.equal(before.entry.findings[0].oid, first)
    const objection = await f.verify(peer.token, first, work, {
      repeat: { ...repeat.repeat, outcome: 'disagrees' },
    })
    const disputed = await f.page(path)
    assert.equal(disputed.entry.findings[0].oid, first)
    assert.equal(disputed.entry.findings[0].review, 'Disputed')
    await f.moderate(mod.token, 'restrict', { oid: objection })
    const withdrawn = await f.page(path + '?offset=12')
    assert.equal(withdrawn.entry.findings[0].oid, first)
    assert.equal(withdrawn.entry.findings[0].review, 'Awaiting repeat')
    await f.moderate(mod.token, 'restore', { oid: objection })
    const restored = await f.page(path)
    assert.equal(restored.entry.findings[0].oid, first)
    assert.equal(restored.entry.findings[0].review, 'Disputed')
  })
})
