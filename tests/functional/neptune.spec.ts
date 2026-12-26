import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import { digest } from '#lib/protocol'
import { survey } from '#missions/neptune/survey'
import ResearchPilot, { api, match, mission, bright } from '#tests/helpers/research'

test.group('Neptune survey', (group) => {
  group.each.setup(async ({ context }) => {
    context.research = new ResearchPilot(context.client)
    return context.research.setup()
  })

  test('search on the research tab keeps live work and exploration while selecting only matches', async ({
    research: f,
    client,
    route,
    assert,
  }) => {
    const { token } = await f.user()
    const hypothesis = await f.propose(token)
    const result = await f.contribute(token, null, { summary: 'Parallax separates sources.' })
    await f.start(token, hypothesis)
    const page = await client.get(route('neptune')).qs({ view: 'research' }).withInertia()
    page.assertStatus(200)
    const { data } = page.body().props
    assert.lengthOf(data.items, 2)
    assert.equal(data.active[0].tip, hypothesis)
    assert.include(data.research.coverage, '1 recent Develop investigation')

    const search = await client.get(route('neptune')).qs({ q: 'parallax' }).withInertia()
    search.assertStatus(200)
    const matches = search.body().props.data
    assert.lengthOf(matches.items, 1)
    assert.equal(matches.items[0].oid.raw, result)
    assert.equal(matches.selection.oid.raw, result)
    assert.deepEqual(matches.research, data.research)
    assert.deepEqual(matches.active, data.active)
    assert.equal(matches.cursor, data.cursor)
  })

  test('selected evidence and independent checks agree on and off the results page', async ({
    research: f,
    client,
    route,
    assert,
  }) => {
    const { source } = await f.setupConfirmedMatch()
    const page = await client.get(route('neptune')).qs({ oid: source }).withInertia()
    page.assertStatus(200)
    const { data } = page.body().props
    assert.include(
      data.items.map((item: { oid: { raw: string } }) => item.oid.raw),
      source
    )
    assert.equal(data.selection.replicationLabel, '1 independent replication')
    assert.equal(data.selection.research.checks, '1 independent check')
    assert.equal(data.selection.research.object, bright.id)

    const search = await client
      .get(route('neptune'))
      .qs({ oid: source, q: 'unmatched' })
      .withInertia()
    search.assertStatus(200)
    const results = search.body().props.data
    assert.isEmpty(results.items)
    assert.deepEqual(results.selection, data.selection)
  })

  test('the research tab refuses a hidden selection even with an explicit commit ID', async ({
    research: f,
    client,
    route,
  }) => {
    const author = await f.user()
    const source = await f.contribute(author.token, null)
    const moderator = await f.user('moderator', true)
    await f.moderate(moderator.token, 'restrict', { oid: source })
    const hidden = await client.get(route('neptune')).qs({ oid: source }).withInertia()
    hidden.assertStatus(404)
    hidden.assertBodyContains({ error: 'unknown_contribution' })
  })

  test('live activity counts devices separately from investigations and publishes no private IDs', async ({
    research: f,
    client,
    route,
    assert,
  }) => {
    const first = await f.user()
    const second = await f.token(first.owner)
    const attempt = await f.start(first.token, null, 'explore')
    await f.start(first.token)
    const peer = await f.user('peer')
    const source = await f.contribute(peer.token)
    await f.start(second.token, source, 'verify')
    const res = await client
      .get(route('neptune'))
      .withInertiaPartialReload('missions/neptune/index', ['activity'])
    res.assertStatus(200)
    const { props } = res.body()
    assert.notProperty(props, 'data')
    assert.equal(props.activity.agents, '2 active agents')
    assert.equal(props.activity.work, '3 investigations')
    assert.deepEqual(
      props.activity.phases.map(({ count }: { count: number }) => count),
      [1, 1, 1]
    )
    assert.lengthOf(props.activity.items, 3)
    assert.equal(props.activity.items[0].phase, 'Verifying')
    for (const id of [first.agent, second.agent, attempt.id])
      assert.notInclude(JSON.stringify(props), id)
  })

  test('public activity excludes hidden tips, suspended researchers, revoked devices and other missions', async ({
    research: f,
    client,
    route,
    assert,
  }) => {
    const mod = await f.user('moderator', true)
    const hidden = await f.user('hidden')
    const base = await f.propose(hidden.token)
    await f.start(hidden.token, base)
    await f.moderate(mod.token, 'restrict', { oid: base })
    const suspended = await f.user('suspended')
    await f.start(suspended.token)
    await f.moderate(mod.token, 'suspend', { handle: 'suspended' })
    const revoked = await f.user('revoked')
    await f.start(revoked.token)
    await db
      .from('agents')
      .where({ id: revoked.agent, owner: revoked.owner })
      .update({ revoked_at: new Date() })
    const other = await f.user('other')
    await f.attempt(other.token)
    const res = await client.get(route('neptune')).withInertia()
    res.assertStatus(200)
    const { activity } = res.body().props
    assert.equal(activity.agents, 'No active agents')
    assert.isEmpty(activity.items)
  })

  test('live activity bounds the list and reports a lower bound beyond 1,000 investigations', async ({
    research: f,
    client,
    route,
    assert,
  }) => {
    const { token } = await f.user()
    const source = await f.contribute(token, null, {}, match)
    await f.repeatedMatches(source, 1000)
    await f.activeTips(Array.from({ length: 1000 }, (_, i) => String(i + 1).padStart(40, '0')))
    await f.start(token)
    const res = await client.get(route('neptune')).withInertia()
    res.assertStatus(200)
    const { activity } = res.body().props
    assert.equal(activity.agents, 'At least 1,001 active agents')
    assert.equal(activity.work, '1,000+ investigations')
    assert.isEmpty(activity.phases)
    assert.isTrue(activity.more)
    assert.lengthOf(activity.items, 8)
    assert.equal(activity.items[0].handle, 'researcher')
  })

  test('the directory exposes practice answers and no survey answers', async ({
    client,
    route,
    assert,
  }) => {
    const index = await client.get(route('neptune.sky'))
    index.assertStatus(200)
    const { answers, fields, training, leads, reports, dataset } = index.body()
    assert.lengthOf(fields, 64)
    assert.lengthOf(new Set(fields), 64)
    assert.lengthOf(training, 3)
    assert.lengthOf(answers, 1)
    for (const answer of answers) assert.include(training, answer.field)
    assert.isTrue(leads.every((id: string) => fields.includes(id)))
    assert.isEmpty(reports)
    assert.match(dataset, /^[0-9a-f]{64}$/)
  })

  test('the atlas follows the verified submission and drops its track when the check is withdrawn', async ({
    client,
    route,
    research: f,
    assert,
  }) => {
    const tracks = async () => {
      const index = await client.get(route('neptune.sky'))
      index.assertStatus(200)
      return index.body().tracks
    }
    const author = await f.user()
    const peer = await f.user('peer')
    const mod = await f.user('moderator', true)
    const observation = match
    const source = await f.contribute(author.token, null, {}, observation)
    assert.isEmpty(await tracks())
    const verification = await f.contribute(
      peer.token,
      source,
      {
        kind: 'verification',
        links: [{ target: source, relation: 'verifies', why: 'Same inputs.' }],
      },
      observation
    )
    assert.deepEqual(await tracks(), [
      {
        id: bright.id,
        verification,
        field: match.field,
        positions: survey.positions(match.field, match.measurements),
      },
    ])
    await f.moderate(mod.token, 'restrict', { oid: verification })
    assert.isEmpty(await tracks())
  })

  test('a direct field download exposes only observations and public controls', async ({
    client,
    route,
    assert,
  }) => {
    const url = route('neptune.field', { field: match.field })
    const response = await client.get(url)
    response.assertStatus(200)
    const tile = response.body()
    assert.equal(tile.id, match.field)
    assert.notProperty(tile, 'catalogue')
    assert.notProperty(tile, 'answers')
    assert.equal(tile.archive, 'DECam')
    assert.lengthOf(tile.frames, 9)
    assert.equal(new Set(tile.frames.map((frame: { exposure: string }) => frame.exposure)).size, 8)
    for (const frame of tile.frames) {
      assert.lengthOf(Buffer.from(frame.pixels, 'base64'), tile.size ** 2)
      assert.isNumber(frame.mask)
      assert.isNumber(frame.weight)
      assert.isNumber(frame.mjd)
    }
    const fits = await client.get(route('neptune.fits', { field: match.field }))
    fits.assertStatus(200)
    assert.equal(digest(fits.body()), tile.sha256)
    const again = await client.get(url)
    assert.deepEqual(tile, again.body())
  })

  test('the sky cannot be used to address hidden or disabled fields', async ({ client, route }) => {
    for (const field of ['A00', 'A09', 'I01', 'J08', 'P17', 'T04', 'blind']) {
      const bad = await client.get('/m/neptune/sky/' + field).header('accept', 'application/json')
      bad.assertStatus(404)
      const download = await client
        .get('/m/neptune/fits/' + field)
        .header('accept', 'application/json')
      download.assertStatus(404)
    }
    await db.from('missions').where({ slug: mission }).update({ enabled: false })
    for (const url of [route('neptune.sky'), route('neptune.field', { field: 'A01' })]) {
      const disabled = await client.get(url).header('accept', 'application/json')
      disabled.assertStatus(404)
    }
  })

  test('only visible field reports with a published method enter coverage, including null searches', async ({
    client,
    route,
    research: f,
    assert,
  }) => {
    const { token } = await f.user()
    const mod = await f.user('moderator', true)
    const reports = async () => {
      const index = await client.get(route('neptune.sky'))
      return index.body().reports
    }
    const metadata = { fields: ['B04', 'B05'], method: 'fabricated' }
    await f.contribute(token, null, { metadata })
    const files = {
      'research/analysis.py': 'import detection.peaks\n',
      'research/detection/peaks.py': 'threshold = 8\n',
      'research/requirements.txt': 'numpy==2.3.5\n',
    }
    const version = digest(
      JSON.stringify(Object.entries(files).map(([path, text]) => [path, digest(text)]))
    )
    const run = await f.prepareResearch(
      token,
      null,
      { summary: 'No detections in two fields.', metadata },
      undefined,
      true,
      files
    )
    await f.publish(token, run)
    assert.deepEqual(await reports(), [
      { fields: metadata.fields, oid: run.tip, owner: 'researcher', method: version },
    ])
    const board = await f.board(token)
    assert.deepEqual(board.research.progress, {
      confirmed: null,
      candidates: 0,
      objects: [],
    })
    await f.moderate(mod.token, 'restrict', { oid: run.tip })
    assert.isEmpty(await reports())
  })

  test('rejects a coverage report with {reason}')
    .with([
      { reason: 'a practice field', fields: ['T03'] },
      { reason: 'a duplicate field', fields: ['A01', 'A01'] },
      { reason: 'no fields', fields: [] },
      { reason: 'an oversized batch', fields: survey.tiles.slice(0, 17) },
    ])
    .run(async ({ research: f }, { fields }) => {
      const { token } = await f.user()
      const { input } = await f.reservation(token, null, { metadata: { fields } })
      await f.expectStatus(f.request(api + '/transfers', token, input), 422)
    })

  const noFiles: Record<string, string> = {}
  test('coordinates without {reason} cannot create a discovery, even with a peer check')
    .with([
      {
        reason: 'more than notes',
        metadata: { fields: [match.field] },
        files: { 'research/README.md': 'No detector' },
      },
      { reason: 'any script', metadata: { fields: [match.field] }, files: noFiles },
      {
        reason: 'a nonempty script',
        metadata: { fields: [match.field] },
        files: { 'research/empty.py': '' },
      },
      {
        reason: 'the original fields',
        metadata: {},
        files: { 'research/fit.py': 'print([])\n' },
      },
    ])
    .run(async ({ research: f, assert }, { metadata, files }) => {
      const { token } = await f.user()
      const peer = await f.user('peer')
      const source = await f.prepareResearch(token, null, { metadata }, match, true, files)
      await f.publish(token, source)
      const check = await f.prepareResearch(
        peer.token,
        source.tip,
        {
          kind: 'verification',
          links: [{ target: source.tip, relation: 'verifies', why: 'Copied the supplied track.' }],
        },
        match,
        true,
        files
      )
      await f.publish(peer.token, check)
      const board = await f.board(token)
      const detail = await f.detail(token, source.tip)
      assert.equal(detail.outcome, 'unscored')
      assert.isEmpty(board.research.progress.objects)
      assert.equal(detail.reports.confirmed, 0)
    })

  test('reproduction rejects a changed helper even with the same observations and main file', async ({
    research: f,
  }) => {
    const author = await f.user()
    const peer = await f.user('peer')
    const project = {
      'research/analyze.py': 'from lib import threshold\n',
      'research/lib.py': 'threshold = 5\n',
    }
    const source = await f.prepareResearch(author.token, null, {}, match, true, project)
    await f.publish(author.token, source)
    const repeat = await f.prepareResearch(
      peer.token,
      source.tip,
      {
        kind: 'verification',
        links: [{ target: source.tip, relation: 'verifies', why: 'Same track.' }],
      },
      match,
      true,
      { ...project, 'research/lib.py': 'threshold = 6\n' }
    )
    const response = await f.admit(repeat)
    response.assertStatus(422)
    response.assertBodyContains({ error: 'verification_mismatch' })
  })

  test('an observation must come from the reported pass', async ({ research: f, assert }) => {
    const { token } = await f.user()
    const fields = survey.tiles.filter((id) => id !== match.field).slice(0, 3)
    const { input } = await f.reservation(token, null, { metadata: { fields } }, match)
    const response = await f.request(api + '/transfers', token, input)
    response.assertStatus(422)
    assert.equal(response.body().error, 'observation_outside_sweep')
  })

  test('predictions and upper limits cannot complete a recovery', async ({
    research: f,
    assert,
  }) => {
    const { token } = await f.user()
    const measurements = match.measurements.map((p, i) => ({
      ...p,
      kind: i < 2 ? p.kind : i === 2 ? ('upper-limit' as const) : ('prediction' as const),
    }))
    const oid = await f.contribute(token, null, {}, { ...match, measurements })
    const detail = await f.detail(token, oid)
    assert.equal(detail.outcome, 'failed')
    assert.notProperty(detail.evidence, 'object')
  })

  test('an unknown product cannot supply a detection', async ({ research: f }) => {
    const { token } = await f.user()
    const measurements = structuredClone(match.measurements)
    measurements[0].product = 'not-in-archive'
    const { input } = await f.reservation(token, null, {}, { ...match, measurements })
    await f.expectStatus(f.request(api + '/transfers', token, input), 422)
  })
})
