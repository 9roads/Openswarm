import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import { digest } from '#lib/protocol'
import registry from '../../missions/beyond-neptune/sources.json' with { type: 'json' }
import BeyondPilot, {
  mission,
  sample,
  track,
  physical,
  sky,
  other,
  position,
  repeat,
} from '#tests/helpers/beyond'
import TestEditor, { headline } from '#tests/helpers/editor'

test.group('Changes to shared evidence', (group) => {
  group.each.setup(async ({ context }) => {
    context.beyond = new BeyondPilot(context.client)
    return context.beyond.setup()
  })

  test('public activity on {view} includes the investigation without its working tip or cursor')
    .with([
      { view: 'progress', path: '' },
      { view: 'research', path: '/research' },
    ])
    .run(async ({ beyond: f, assert }, { path }) => {
      const { token } = await f.user()
      await f.start(token)
      const { activity } = await f.page(path)
      assert.lengthOf(activity.items, 1)
      assert.equal(activity.items[0].said, 'Check an archive selection')
      assert.notProperty(activity, 'cursor')
      assert.notProperty(activity.items[0], 'tip')
    })

  test('an invalid {field} does not reach the journal query')
    .with([
      { view: 'beyond.history', field: 'edition', value: 'absent' },
      { view: 'beyond.discoveries', field: 'type', value: 'star' },
      { view: 'beyond.research', field: 'scope', value: 'earth' },
    ] as const)
    .run(async ({ client, route }, { view, field, value }) => {
      const res = await client
        .get(route(view))
        .qs({ [field]: value })
        .header('accept', 'application/json')
      res.assertStatus(422)
      res.assertBodyContains({ errors: [{ field }] })
    })

  test('the empty objective and type options return all discoveries', async ({
    beyond: f,
    assert,
  }) => {
    const { token } = await f.user()
    const first = await f.openClaim(token, track)
    const second = await f.openClaim(token, physical, 'dwarf-planets')
    const result = await f.page('/discoveries?scope=&type=')
    assert.sameMembers(
      result.rows.map((r: { oid: string }) => r.oid),
      [first, second]
    )
  })

  test('a public report identifies the submitted method, source registry and evidence checker', async ({
    beyond: f,
    assert,
  }) => {
    const { token } = await f.user()
    const path = 'research/measure.py'
    const script = '# A locally reviewed measurement.\n'
    const oid = await f.submit(token, { extra: { [path]: script } })
    const { entry } = await f.page('/research/' + oid)
    assert.equal(entry.method, digest(JSON.stringify([[path, digest(script)]])))
    assert.equal(entry.dataset, digest(JSON.stringify(registry)))
    assert.match(entry.checker, /^[a-f0-9]{64}$/)
    assert.notEqual(entry.checker, entry.dataset)
    assert.isEmpty(entry.slices)
  })

  test('a Git audit withdraws credit and the cited edition when a supporting test disappears', async ({
    beyond: f,
    assert,
  }) => {
    const author = await f.user()
    const peer = await f.user('peer')
    const oid = await f.openClaim(author.token, track)
    const finding = f.finding(oid, track, 'M1')
    const source = await f.submit(author.token, finding)
    await f.verify(peer.token, source, finding)
    const editor = new TestEditor(f)
    const cleanup = editor.setup()
    try {
      await editor.run()
      const before = await f.page()
      const detail = await f.page('/research/' + oid)
      assert.equal(detail.entry.details.checks[0].status, 'Supported')
      assert.equal(before.update?.title, headline)
      assert.isTrue(f.repo.refs.delete('test/' + mission + '/refs/swarm/c/' + source))
      const recovery = await f.internal('/internal/reconcile', { audit: true })
      recovery.assertStatus(200)
      const current = await f.page()
      const after = await f.page('/research/' + oid)
      assert.notEqual(after.entry.details.checks[0].status, 'Supported')
      assert.notEqual(current.sync.edition, before.sync.edition)
      assert.notEqual(current.update?.title, headline)
      const history = await f.page('/updates')
      assert.isEmpty(history.editions)
      assert.lengthOf(editor.prompts, 1)
    } finally {
      cleanup()
    }
  })

  test('the fit counts 128 unique inputs once across shared paths and rejects the next', async ({
    beyond: f,
  }) => {
    const { token, owner } = await f.user()
    const id = (n: number) => String(n).padStart(40, '0')
    // A chain of immutable receipts with a second route to its penultimate node.
    await db.rawQuery(
      `
      WITH inputs AS (
        INSERT INTO contributions(mission,oid,owner,kind,types,scope,summary,extension)
        SELECT ?,lpad(n::text,40,'0'),?,'result',ARRAY['analysis'],'icy-bodies','Test input','{"input":{}}'::jsonb
        FROM generate_series(1,129) n RETURNING mission,oid
      )
      INSERT INTO beyond_reports(mission,oid,version,requirements,exposures,independent,viable,content_key)
      SELECT mission,oid,1,'{}','{}',false,false,oid FROM inputs`,
      [mission, owner]
    )
    await db.rawQuery(
      `
      INSERT INTO beyond_dependencies(mission,dependent,source)
      SELECT ?,lpad(n::text,40,'0'),lpad((n-1)::text,40,'0') FROM generate_series(2,129) n`,
      [mission]
    )
    await f.openClaim(token, { ...physical, dependencies: [id(128), id(127)] })
    const data = await f.grantResearch(token, {
      claim: { ...physical, dependencies: [id(129)] },
      links: [{ target: id(129), relation: 'uses_data', why: 'Fit uses this input.' }],
    })
    const response = await f.admit(data)
    response.assertStatus(422)
    response.assertBodyContains({ error: 'fit_too_large' })
  })

  test('a repeat cannot serve as a new calibration', async ({ beyond: f }) => {
    const author = await f.user()
    const peer = await f.user('peer')
    const source = await f.submit(author.token)
    const oid = await f.verify(peer.token, source)
    const data = await f.grantResearch(author.token, {
      claim: { ...physical, dependencies: [oid] },
      links: [{ target: oid, relation: 'uses_data', why: 'Check a proposed calibration.' }],
    })
    const response = await f.admit(data)
    response.assertStatus(422)
    response.assertBodyContains({ error: 'invalid_dependency' })
  })

  test('a correction across 2049 aliases leaves another body and its visits untouched', async ({
    beyond: f,
    assert,
  }) => {
    const author = await f.user()
    const peer = await f.user('peer')
    const moderator = await f.user('moderator', true)
    const oid = await f.support(author.token, peer.token, track)
    const otherBody = await f.submit(author.token, {
      claim: { ...track, parameters: { ...track.parameters, body: 'two' } },
      observation: {
        ...sky,
        measurements: [{ ...position, exposure: 'other-visit', inputs: [other.id] }],
      },
      inputs: [{ ...other, exposure: 'other-visit' }],
    })
    // Fill the historical projection in one operation so the regression
    // exercises a single moderation, without thousands of checkout attempts.
    await db.rawQuery(
      `
      WITH copies AS (
        INSERT INTO contributions(mission,oid,owner,kind,types,scope,summary,extension)
        SELECT mission,lpad(n::text,40,'0'),owner,kind,types,scope,summary,extension
        FROM contributions CROSS JOIN generate_series(1,2048) n
        WHERE mission=? AND oid=? RETURNING mission,oid
      )
      INSERT INTO beyond_reports(mission,oid,claim,category,conclusion,body,identity,content_key,
        exposures,version,viable,independent,requirements,status)
      SELECT c.mission,c.oid,c.oid,r.category,r.conclusion,r.body,r.identity,c.oid,
        '{}',r.version,r.viable,false,r.requirements,'Investigating'
      FROM copies c JOIN beyond_reports r ON r.mission=c.mission AND r.oid=?`,
      [mission, oid, oid]
    )
    const untouched = async () => {
      const report = await f.page('/research/' + otherBody)
      return report.entry
    }
    const before = await untouched()
    assert.equal(before.measurements[0].exposure, 'other-visit')
    const initial = await f.page()
    assert.equal(initial.goals[0].found, 1)
    await f.moderate(moderator.token, 'restrict', { oid })
    const after = await f.page()
    assert.equal(after.goals[0].found, 0)
    assert.deepEqual(await untouched(), before)
    await f.moderate(moderator.token, 'restore', { oid })
    const restored = await f.page()
    assert.equal(restored.goals[0].found, 1)
    assert.equal(restored.overview, initial.overview)
    assert.deepEqual(await untouched(), before)
  })

  test('the evidence behind a count transfers to a surviving report of the same body', async ({
    beyond: f,
    assert,
  }) => {
    const author = await f.user()
    const peer = await f.user('peer')
    const moderator = await f.user('moderator', true)
    const first = await f.support(author.token, peer.token, track)
    const second = await f.support(author.token, peer.token, track, 'planet-nine')
    const [holder, alternate] = [first, second].sort()
    const checkCredit = async (winner: string) => {
      const { rows } = await f.page('/discoveries?objective=icy-bodies')
      const progress = await f.page()
      assert.deepEqual(
        rows.map((row: { oid: string }) => row.oid),
        [winner]
      )
      assert.equal(progress.goals[0].found, 1)
    }

    await checkCredit(holder)
    await f.moderate(moderator.token, 'restrict', { oid: holder })
    await checkCredit(alternate)
    await f.moderate(moderator.token, 'restore', { oid: holder })
    await checkCredit(holder)
  })

  test('a previous recovery still rules out novelty when only the new claim changes', async ({
    beyond: f,
    assert,
  }) => {
    const author = await f.user()
    const peer = await f.user('peer')
    const moderator = await f.user('moderator', true)
    const known = await f.support(author.token, peer.token, {
      ...track,
      conclusion: 'recovery',
      parameters: { ...track.parameters, match: 'known' },
    })
    const newer = await f.support(author.token, peer.token, track)
    const checkNovelty = async (status: string, count: number) => {
      const { entry } = await f.page('/research/' + newer)
      const progress = await f.page()
      assert.equal(entry.details.status, status)
      assert.equal(progress.goals[0].found, count)
    }

    await checkNovelty('Disputed', 0)
    await f.moderate(moderator.token, 'restrict', { oid: known })
    await checkNovelty('Supported', 1)
    await f.moderate(moderator.token, 'restore', { oid: known })
    await checkNovelty('Disputed', 0)
  })

  test('a repeat loses credit on suspension and an independent disagreement remains visible', async ({
    beyond: f,
    assert,
  }) => {
    const author = await f.user()
    const peer = await f.user('peer')
    const third = await f.user('other')
    const moderator = await f.user('moderator', true)
    const oid = await f.openClaim(author.token, physical, 'dwarf-planets')
    const testWork = { ...f.finding(oid, physical, 'P1'), scope: 'dwarf-planets' }
    const source = await f.submit(author.token, testWork)
    await f.verify(peer.token, source, testWork)
    const read = async () => {
      const page = await f.page('/research/' + oid)
      return page.entry.details
    }
    const initial = await read()
    assert.equal(initial.checks[0].status, 'Supported')
    await f.moderate(moderator.token, 'suspend', { handle: 'peer' })
    const paused = await read()
    assert.notEqual(paused.checks[0].status, 'Supported')
    await f.verify(third.token, source, testWork, {
      repeat: { ...repeat.repeat, outcome: 'inconclusive', controls: 'failed' },
    })
    const unclear = await read()
    assert.equal(unclear.status, 'Investigating')
    assert.notEqual(unclear.checks[0].status, 'Supported')
    await f.moderate(moderator.token, 'reinstate', { handle: 'peer' })
    const restored = await read()
    assert.equal(restored.checks[0].status, 'Supported')
    const challenger = await f.user('challenger')
    await f.verify(challenger.token, source, testWork, {
      repeat: { ...repeat.repeat, outcome: 'disagrees' },
    })
    const contested = await read()
    assert.equal(contested.status, 'Disputed')
    assert.equal(contested.checks[0].status, 'Disputed')
  })

  test('the exposure total excludes a contested measurement until the objection is hidden', async ({
    beyond: f,
    assert,
  }) => {
    const { challenge } = await f.measurementChallenge()
    const moderator = await f.user('moderator', true)
    const visits = async () => {
      const { overview } = await f.page()
      return overview
    }
    assert.include(await visits(), 'one telescope image')
    const oid = await challenge()
    assert.notInclude(await visits(), 'telescope image')
    await f.moderate(moderator.token, 'restrict', { oid })
    assert.include(await visits(), 'one telescope image')
    await f.moderate(moderator.token, 'restore', { oid })
    assert.notInclude(await visits(), 'telescope image')
  })

  test('the {surface} marks a contested measurement while the objection is visible')
    .with([{ surface: 'recent list' }, { surface: 'journal entry' }])
    .run(async ({ beyond: f, assert }, { surface }) => {
      const { source, challenge } = await f.measurementChallenge()
      const moderator = await f.user('moderator', true)
      const disputed = async () => {
        if (surface === 'journal entry') {
          const { entry } = await f.page('/research/' + source)
          return entry.disputed
        }
        const { recent } = await f.page()
        return recent.find((r: { oid: string }) => r.oid === source)?.disputed
      }
      assert.isFalse(await disputed())
      const oid = await challenge()
      assert.isTrue(await disputed())
      await f.moderate(moderator.token, 'restrict', { oid })
      assert.isFalse(await disputed())
      await f.moderate(moderator.token, 'restore', { oid })
      assert.isTrue(await disputed())
    })

  test('a linked measurement is shown on the correct track until its source is restricted', async ({
    beyond: f,
    assert,
  }) => {
    const { token } = await f.user()
    const mod = await f.user('moderator', true)
    const source = await f.submit(token, { observation: sky, inputs: [sample] })
    const original = await f.openClaim(token, track)
    const different = await f.openClaim(token, {
      ...track,
      parameters: { ...track.parameters, body: 'two' },
    })
    const oid = await f.submit(token, {
      claim: { ...track, dependencies: [source] },
      links: [{ target: source, relation: 'uses_data', why: 'Fit uses this position.' }],
    })
    const before = await f.page('/research/' + oid)
    assert.deepEqual(
      before.entry.timeline.map((r: { oid: string }) => r.oid),
      [source]
    )
    assert.deepEqual(
      before.entry.related.map((r: { oid: string }) => r.oid),
      [original]
    )
    assert.notInclude(JSON.stringify(before.entry.related), different)
    await f.moderate(mod.token, 'restrict', { oid: source })
    const after = await f.page('/research/' + oid)
    assert.isEmpty(after.entry.timeline)
    assert.notInclude(JSON.stringify(after.entry), source)
  })
})
