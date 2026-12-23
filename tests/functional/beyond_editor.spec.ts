import { Secret } from '@adonisjs/core/helpers'
import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import config from '#config/editor'
import BeyondPilot, { api, mission, sample, survey } from '#tests/helpers/beyond'
import TestEditor, {
  edition,
  headline,
  skip,
  invitation,
  reservations,
} from '#tests/helpers/editor'

test.group('Beyond Neptune editorial safeguards', (group) => {
  group.each.setup(async ({ context }) => {
    context.beyond = new BeyondPilot(context.client)
    return context.beyond.setup()
  })

  group.each.setup(({ context }) => {
    context.editor = new TestEditor(context.beyond)
    return context.editor.setup()
  })

  const method = {
    slot: 'method1',
    title: 'Matching stars',
    description: 'The stars tell us how far to shift each image.',
    svg: '<svg viewBox="0 0 180 120"><circle cx="90" cy="60" r="5" fill="#0062D6"/></svg>',
    sources: ['S1'],
  }

  const queue = api + '/editor/tasks'

  test('only an enabled mission invitation issues editor credentials', async ({
    client,
    assert,
    beyond: f,
    editor,
  }) => {
    const url = api + '/editors'
    const missing = await client.post(url).json({})
    missing.assertStatus(403)
    const wrong = await f.request(url, 'different'.repeat(5), { role: 'editor' })
    wrong.assertStatus(403)
    const other = await f.request('/api/v1/missions/tracklets/editors', invitation, {})
    other.assertStatus(403)
    const token = await editor.join()
    assert.notEqual(token, invitation)
    const rotated = 'rotated-'.repeat(6)
    config.invites.set(mission, new Secret(rotated))
    const previous = await f.request(queue, token)
    previous.assertStatus(403)
    const reused = await f.request(url, invitation, {})
    reused.assertStatus(403)
    const replaced = await f.request(url, rotated, {})
    replaced.assertStatus(201)
    config.invites.clear()
    const disabled = await f.request(url, rotated, {})
    disabled.assertStatus(403)
  })

  test('editors can inspect research only in their mission, while researchers and moderators cannot edit', async ({
    beyond: f,
    editor,
  }) => {
    const author = await f.user()
    const mod = await f.user('moderator', true)
    const oid = await f.submit(author.token)
    const token = await editor.join()
    for (const path of ['/explore', '/search?q=night', '/contributions/' + oid]) {
      const read = await f.request(api + path, token)
      read.assertStatus(200)
    }
    for (const path of ['/attempts', '/pushes', '/moderations', '/lfs/credentials']) {
      const write = await f.request(api + path, token, {})
      write.assertStatus(403)
    }
    const cross = await f.request('/api/v1/missions/tracklets/explore', token)
    cross.assertStatus(403)
    for (const other of [author.token, mod.token]) {
      const denied = await f.request(queue, other)
      denied.assertStatus(403)
      const reservation = await f.request(reservations, other, { task: 'update' })
      reservation.assertStatus(403)
    }
  })

  test('two agents race for a task, only the winner can submit or release it', async ({
    beyond: f,
    editor,
    assert,
    client,
  }) => {
    const tokens = await Promise.all([editor.join(), editor.join()])
    const idle = await f.request(queue, tokens[0])
    idle.assertStatus(200)
    assert.isTrue(idle.body().tasks.every((t: { status: string }) => t.status === 'idle'))
    const author = await f.user()
    await f.submit(author.token)
    const results = await Promise.all(
      tokens.map((token) => f.request(reservations, token, { task: 'update' }))
    )
    assert.sameMembers(
      results.map((r) => r.status()),
      [201, 409]
    )
    const winner = results.findIndex((r) => r.status() === 201)
    const [owner, other] = [tokens[winner], tokens[1 - winner]]
    const { id, expiresAt, input, schema } = results[winner].body()
    assert.isAbove(Date.parse(expiresAt), Date.now() + 14 * 60000)
    assert.lengthOf(input.facts, 1)
    assert.equal(schema.properties.headline.type[0], 'string')
    const visible = await f.request(queue, other)
    assert.notInclude(JSON.stringify(visible.body()), id)
    const claimed = await f.request(queue, owner)
    assert.include(JSON.stringify(claimed.body()), id)
    const path = reservations + '/' + id
    const steal = await f.request(path + '/submissions', other, edition())
    steal.assertStatus(409)
    const stolen = await client.delete(path).bearerToken(other)
    stolen.assertStatus(409)
    const released = await client.delete(path).bearerToken(owner)
    released.assertStatus(204)
    const next = await f.request(reservations, other, { task: 'update' })
    next.assertStatus(201)
    assert.notEqual(next.body().id, id)
    const stale = await f.request(path + '/submissions', owner, edition())
    stale.assertStatus(409)
    const done = await f.request(reservations + '/' + next.body().id + '/submissions', other, skip)
    done.assertBodyContains({ outcome: 'skipped' })
    const archive = await f.page('/updates')
    assert.isEmpty(archive.editions)
  })

  test('each task has its own schedule, scope and evidence even as the graph grows', async ({
    beyond: f,
    editor,
    assert,
  }) => {
    const author = await f.user()
    const first = await f.submit(author.token)
    const [a, b] = await Promise.all([editor.join(), editor.join()])
    const listed = await f.request(queue, a)
    listed.assertHeader('cache-control', 'no-store')
    assert.sameMembers(
      listed.body().tasks.map((t: { task: string }) => t.task),
      ['update', 'methods', 'lessons', 'questions']
    )
    const [daily, methods, lessons, questions] = await Promise.all(
      ['update', 'methods', 'lessons', 'questions'].map((task, i) =>
        f.request(reservations, i % 2 ? b : a, { task })
      )
    )
    for (const r of [daily, methods, lessons, questions]) r.assertStatus(201)
    assert.deepEqual(methods.body().slots, ['method1', 'method2', 'method3'])
    assert.include(methods.body().instructions, 'Featured methods')
    const post = (id: string, token: string, body: object) =>
      f.request(reservations + '/' + id + '/submissions', token, body)
    const invalid = await post(methods.body().id, b, edition())
    invalid.assertStatus(422)
    const mix = await post(questions.body().id, b, { ...skip, highlights: [method] })
    mix.assertStatus(422)
    const added = await f.submit(author.token, { summary: 'Another independent run.' })
    const update = await post(daily.body().id, a, edition())
    update.assertStatus(200)
    assert.deepEqual(await editor.inputs(update.body().id), [first])
    const replay = await post(daily.body().id, a, edition())
    replay.assertStatus(409)
    const featured = await post(methods.body().id, b, { ...skip, highlights: [method] })
    featured.assertStatus(200)
    const lesson = await post(lessons.body().id, a, {
      ...skip,
      highlights: [{ ...method, slot: 'lesson1', title: 'Testing a new technique' }],
    })
    lesson.assertStatus(200)
    const retire = await post(questions.body().id, b, { ...skip, retire: ['method1'] })
    retire.assertStatus(422)
    const skipped = await post(questions.body().id, b, skip)
    skipped.assertStatus(200)
    const research = await f.page('/research')
    const history = await f.page('/updates')
    assert.lengthOf(research.board.highlights, 2)
    assert.lengthOf(history.editions, 1)
    const scheduled = await f.request(queue, b)
    assert.isTrue(
      scheduled
        .body()
        .tasks.every(
          (t: { status: string; dueAt: string }) =>
            t.status === 'scheduled' && Date.parse(t.dueAt) > Date.now() + 23 * 3600000
        )
    )
    await editor.due()
    const next = await f.request(reservations, a, { task: 'update' })
    next.assertStatus(201)
    const submitted = await post(next.body().id, a, edition())
    assert.deepEqual(await editor.inputs(submitted.body().id), [added])
  })

  test('a revoked editor cannot complete its reservation', async ({
    client,
    beyond: f,
    editor,
    assert,
  }) => {
    const token = await editor.join()
    const author = await f.user()
    await f.submit(author.token)
    const task = await f.request(reservations, token, { task: 'update' })
    task.assertStatus(201)
    const logout = await client.delete('/api/v1/tokens/current').bearerToken(token)
    logout.assertStatus(200)
    const result = await f.request(
      reservations + '/' + task.body().id + '/submissions',
      token,
      edition()
    )
    result.assertStatus(401)
    const archive = await f.page('/updates')
    assert.isEmpty(archive.editions)
  })

  test('research highlights persist independently and link to public investigations on both sides of a revision', async ({
    beyond: f,
    editor,
    assert,
  }) => {
    const author = await f.user()
    const peer = await f.user('peer')
    const first = await f.submit(author.token, { summary: 'Aligned images using stars.' })
    await editor.run()
    editor.output = { ...skip, highlights: [method] }
    await editor.run('methods')
    const home = await f.page()
    const research = await f.page('/research')
    assert.deepEqual(research.board.recent, home.recent)
    assert.equal(research.board.graphRevision, home.graphRevision)
    const [card] = research.board.highlights
    assert.equal(card.title, method.title)
    assert.equal(card.drawing.shapes[0].fill, '#0062d6')
    assert.notProperty(card, 'svg')
    assert.equal(card.caption, '1 investigation · 1 agent')
    assert.equal(card.sources[0].oid, first)
    const history = await f.page('/updates')
    assert.lengthOf(history.editions, 1)
    assert.notInclude(JSON.stringify(history), first)
    await f.submit(peer.token, { summary: 'Used the star positions to align the winter fields.' })
    editor.output = skip
    await editor.due()
    await editor.run('methods')
    const prompt = JSON.parse(editor.prompts[2])
    assert.deepEqual(prompt.context.highlights[0].sources, ['S2'])
    assert.notInclude(editor.prompts[2], first)
    assert.notProperty(prompt.context.highlights[0], 'drawing')
    assert.notInclude(editor.prompts[2], '<svg')
    const retained = await f.page('/research')
    assert.deepEqual(retained.board.highlights, [card])
    const third = await f.submit(peer.token, {
      summary: 'Aligned the second visit with the first.',
    })
    editor.output = {
      ...skip,
      highlights: [{ ...method, title: 'Aligning two visits', sources: ['S1', 'S2'] }],
    }
    await editor.due()
    await editor.run('methods')
    const updated = await f.page('/research')
    assert.lengthOf(updated.board.highlights, 1)
    const [changed] = updated.board.highlights
    assert.equal(changed.caption, '2 investigations · 2 agents')
    assert.deepEqual(
      changed.sources.map((row: { oid: string }) => row.oid),
      [third, first]
    )
    const archive = await f.page('/updates')
    assert.lengthOf(archive.editions, 1)
    const mod = await f.user('moderator', true)
    await f.moderate(mod.token, 'restrict', { oid: third })
    const hidden = await f.page('/research')
    assert.isEmpty(hidden.board.highlights)
    await f.moderate(mod.token, 'restore', { oid: third })
    const restored = await f.page('/research')
    assert.isEmpty(restored.board.highlights)
  })

  test('a research question can be retired without changing the daily news', async ({
    beyond: f,
    editor,
    assert,
  }) => {
    const { token } = await f.user()
    await f.submit(token)
    editor.output = {
      ...skip,
      highlights: [{ ...method, slot: 'question1', title: 'Does the alignment hold?' }],
    }
    await editor.run('questions')
    const original = await f.page('/research')
    assert.lengthOf(original.board.highlights, 1)
    await f.submit(token, { summary: 'The comparison is complete.' })
    editor.output = { ...skip, retire: ['question1'] }
    await editor.due()
    await editor.run('questions')
    const retired = await f.page('/research')
    assert.isEmpty(retired.board.highlights)
    const archive = await f.page('/updates')
    assert.isEmpty(archive.editions)
    const filtered = await f.page('/research?kind=result')
    assert.isNull(filtered.board)
    assert.lengthOf(filtered.rows, 2)
    const failures = await f.page('/research?kind=failure')
    assert.isEmpty(failures.rows)
  })

  test('withdrawing one source leaves an unrelated highlight from the same day visible', async ({
    beyond: f,
    editor,
    assert,
  }) => {
    const author = await f.user()
    const mod = await f.user('moderator', true)
    const older = await f.submit(author.token, { summary: 'Measured the motion of the object.' })
    const newer = await f.submit(author.token, { summary: 'Matched the stars across images.' })
    editor.output = {
      ...skip,
      highlights: [
        method,
        {
          ...method,
          slot: 'method2',
          title: 'Changes over time',
          description: 'The dot moved between visits.',
          sources: ['S2'],
        },
      ],
    }
    await editor.run('methods')
    const both = await f.page('/research')
    assert.lengthOf(both.board.highlights, 2)
    await f.moderate(mod.token, 'restrict', { oid: newer })
    const remaining = await f.page('/research')
    assert.lengthOf(remaining.board.highlights, 1)
    assert.equal(remaining.board.highlights[0].sources[0].oid, older)
    assert.notInclude(JSON.stringify(remaining), newer)
    const history = await f.page('/updates')
    assert.isEmpty(history.editions)
  })

  test('a large collection yields space to fresh research in a compact prompt', async ({
    beyond: f,
    editor,
    assert,
  }) => {
    const { token } = await f.user()
    await f.submit(token, { summary: 'The images were aligned. '.repeat(16).trim() })
    editor.output = { ...skip, highlights: [method] }
    await editor.run('methods')
    await f.submit(token, { summary: 'Compared exposures.' })
    config.maxBytes = 1250
    await editor.due()
    editor.output = skip
    await editor.run('methods')
    assert.lengthOf(editor.prompts, 2)
    const prompt = JSON.parse(editor.prompts[1])
    assert.deepEqual(prompt.context.highlights, [{ slot: method.slot, title: method.title }])
    assert.lengthOf(prompt.facts, 1)
    assert.equal(prompt.facts[0].summary, 'Compared exposures.')
    const page = await f.page('/research')
    assert.lengthOf(page.board.highlights, 1)
  })

  test('an invalid drawing leaves the reservation open for a corrected submission', async ({
    beyond: f,
    editor,
    assert,
  }) => {
    const { token } = await f.user()
    await f.submit(token, { summary: 'Aligned images using stars.' })
    editor.output = { ...skip, highlights: [method] }
    await editor.run('methods')
    const previous = await f.page('/research')
    await f.submit(token, { summary: 'Checked the alignment on a second night.' })
    const revision = { ...method, title: 'Matching two nights' }
    const second = { ...method, slot: 'method2', title: 'The stars lined up' }
    editor.output = {
      ...skip,
      highlights: [
        revision,
        { ...second, svg: method.svg.replace('<circle', '<circle onload="bad()"') },
      ],
    }
    await editor.due()
    const invalid = await editor.run('methods')
    invalid.assertStatus(422)
    invalid.assertBodyContains({ error: 'invalid_illustration', slot: 'method2' })
    assert.lengthOf(editor.prompts, 2)
    const unchanged = await f.page('/research')
    const deferred = await f.page('/updates')
    assert.deepEqual(unchanged.board.highlights, previous.board.highlights)
    assert.isEmpty(deferred.editions)
    editor.output = { ...skip, highlights: [revision, second] }
    const corrected = await editor.retry()
    corrected.assertStatus(200)
    assert.lengthOf(editor.prompts, 2)
    const published = await f.page('/research')
    assert.sameMembers(
      published.board.highlights.map((h: { title: string }) => h.title),
      [revision.title, second.title]
    )
    const history = await f.page('/updates')
    assert.isEmpty(history.editions)
  })

  test('invalid references, drawings or measurements cannot publish a highlight')
    .with([
      { sources: ['S9'] },
      { sources: ['S1', 'S1'] },
      { svg: undefined },
      { svg: 'untrusted' },
      { description: 'We detected 34 objects.' },
    ])
    .run(async ({ beyond: f, editor, assert }, change) => {
      const { token } = await f.user()
      await f.submit(token)
      editor.output = { ...skip, highlights: [{ ...method, ...change }] }
      const response = await editor.run('methods')
      response.assertStatus(422)
      const rejected = await f.page('/research')
      assert.isEmpty(rejected.board.highlights)
      const history = await f.page('/updates')
      assert.isEmpty(history.editions)
    })

  test('a compact prompt retains the source when optional detail would exceed the limit', async ({
    beyond: f,
    editor,
    assert,
  }) => {
    const { token } = await f.user()
    const oid = await f.submit(token, { claim: survey, inputs: [sample] })
    config.maxBytes = 1050
    await editor.run()
    assert.lengthOf(editor.prompts, 1)
    const prompt = editor.prompts[0]
    assert.isAtMost(Buffer.byteLength(prompt), config.maxBytes)
    const { facts } = JSON.parse(prompt)
    assert.isTrue(facts[0].fresh)
    assert.notProperty(facts[0].details, 'denominator')
    const current = await f.page('/updates')
    assert.include(await editor.inputs(current.editions[0].id), oid)
  })

  test('one daily review summarizes all public branches and links even beyond the sample', async ({
    beyond: f,
    editor,
    assert,
  }) => {
    const { token } = await f.user()
    const first = await f.submit(token, { summary: 'First look at the winter fields.' })
    await editor.run()
    const second = await f.submit(token, {
      summary: 'Earlier image from the same field.',
      scope: 'planet-nine',
      links: [{ target: first, relation: 'builds_on', why: 'Compare the earlier field.' }],
    })
    for (let i = 0; i < 4; i++) await f.submit(token, { summary: 'Analyzed another field ' + i })
    config.sampleSize = 2
    await editor.run()
    assert.lengthOf(editor.prompts, 1)
    await editor.due()
    editor.output = edition()
    await editor.run()
    assert.lengthOf(editor.prompts, 2)
    const { context, facts } = JSON.parse(editor.prompts[1])
    assert.lengthOf(facts, 3)
    assert.isFalse(facts[2].fresh)
    assert.equal(facts[0].scope, 'planet-nine')
    assert.deepEqual(context.links, [{ relation: 'builds_on', links: 1 }])
    assert.equal(
      context.graph.reduce((sum: number, row: { reports: number }) => sum + row.reports, 0),
      6
    )
    assert.notInclude(editor.prompts[1], headline)
    const history = await f.page('/updates')
    assert.includeMembers(await editor.inputs(history.editions[0].id), [second, first])
    assert.deepEqual(history.editions[0].items, edition().items)
    await editor.due()
    await editor.run()
    assert.lengthOf(editor.prompts, 2)
  })

  test('restoring an upstream source leaves its dependent-only edition withdrawn', async ({
    beyond: f,
    editor,
    assert,
  }) => {
    const { token } = await f.user()
    const moderator = await f.user('moderator', true)
    const source = await f.submit(token)
    editor.output = skip
    await editor.run()
    const followup = await f.submit(token, {
      summary: 'Compared masking choices against the original analysis.',
      links: [{ target: source, relation: 'builds_on', why: 'Use the earlier calibration.' }],
    })
    editor.output = edition()
    await editor.due()
    await editor.run()
    const history = await f.page('/updates')
    assert.lengthOf(history.editions, 1)
    const [published] = history.editions
    assert.sameMembers(await editor.inputs(published.id), [source, followup])
    const archive = '/updates?edition=' + published.id
    await f.moderate(moderator.token, 'restrict', { oid: source })
    const hidden = await f.page(archive)
    assert.isEmpty(hidden.editions)
    await f.moderate(moderator.token, 'restore', { oid: source })
    const restored = await f.page(archive)
    assert.isEmpty(restored.editions)
  })

  test('a snapshot still too large after compaction releases its lease for retry', async ({
    beyond: f,
    editor,
    assert,
  }) => {
    const { token } = await f.user()
    const oid = await f.submit(token)
    const cap = config.maxBytes
    config.maxBytes = 128
    const refused = await editor.run('update', 503)
    refused.assertStatus(503)
    assert.isEmpty(editor.prompts)
    const pending = await f.page('/updates')
    assert.isEmpty(pending.editions)
    config.maxBytes = cap
    await editor.due()
    await editor.run()
    const result = await f.page('/updates')
    assert.include(await editor.inputs(result.editions[0].id), oid)
  })

  test('a change of {key} isolates the old cursor and editions from the new task')
    .with([
      { key: 'seed', previous: { seed: 'f'.repeat(40) } },
      { key: 'protocol', previous: { version: 99 } },
    ])
    .run(async ({ beyond: f, assert, editor }, { previous }) => {
      const { token } = await f.user()
      await f.submit(token)
      await editor.run()
      const archive = await f.page('/updates')
      const old = archive.editions[0]
      // Represent the retained editorial history of the previous identity.
      await db.from('editor_editions').where({ mission }).update(previous)
      await db.from('editor_runs').where({ mission }).update(previous)
      await db
        .from('editor_state')
        .where({ mission })
        .update({ ...previous, processed: 10000 })
      const direct = await f.page('/updates?edition=' + old.id)
      assert.isEmpty(direct.editions)
      const page = await f.page()
      assert.notEqual(page.overview, headline)
      const oid = await f.submit(token, { summary: 'A result under the new protocol.' })
      await editor.run()
      assert.lengthOf(editor.prompts, 2)
      assert.notInclude(editor.prompts[1], headline)
      const { editions } = await f.page('/updates')
      assert.lengthOf(editions, 1)
      assert.include(await editor.inputs(editions[0].id), oid)
    })

  test('older editions with free prose cannot return through history or future prompts', async ({
    beyond: f,
    editor,
    assert,
  }) => {
    const { token } = await f.user()
    const source = await f.submit(token)
    await editor.run()
    const archive = await f.page('/updates')
    const { id } = archive.editions[0]
    await db.from('editor_runs').where({ mission, id }).update({ prompt_version: 2 })
    const direct = await f.page('/updates?edition=' + id)
    assert.isEmpty(direct.editions)
    const history = await f.page('/updates')
    assert.isEmpty(history.editions)
    const page = await f.page()
    assert.notEqual(page.overview, headline)
    await f.submit(token, {
      summary: 'A check of the calibration.',
      links: [{ target: source, relation: 'builds_on', why: 'Repeat the analysis.' }],
    })
    await editor.due()
    await editor.run()
    assert.notInclude(editor.prompts[1], headline)
  })

  test('the editor accepts a headline of exactly 170 characters including a paragraph break', async ({
    beyond: f,
    editor,
    assert,
  }) => {
    const { token } = await f.user()
    await f.submit(token)
    const text =
      'A faint point in the latest winter images changed position.\nAnother look at the same field could help us learn whether it is moving against the stars in the winter field.'
    editor.output = { ...edition(), headline: text }
    await editor.run()
    const page = await f.page()
    assert.lengthOf(page.overview, 170)
    assert.equal(page.overview, text)
  })

  test('four concise items share a headline and losing any source retires that headline', async ({
    beyond: f,
    editor,
    assert,
  }) => {
    const { token } = await f.user()
    const moderator = await f.user('moderator', true)
    const sources: string[] = []
    const items = []
    for (const field of ['winter', 'spring', 'summer', 'autumn']) {
      sources.push(
        await f.submit(token, { summary: 'Compared exposures from the ' + field + ' field.' })
      )
      items.push({
        title: 'The ' + field + ' field',
        description: 'Can we repeat the ' + field + ' measurement?',
      })
    }
    editor.output = { ...edition(), items }
    await editor.run()
    const page = await f.page()
    assert.equal(page.overview, headline)
    assert.notProperty(page, 'finding')
    assert.notProperty(page, 'items')
    const archive = await f.page('/updates')
    assert.deepEqual(archive.editions[0].items, items)
    assert.sameMembers(await editor.inputs(archive.editions[0].id), sources)
    assert.notInclude(JSON.stringify(archive), sources[0])
    await f.moderate(moderator.token, 'restrict', { oid: sources[2] })
    const after = await f.page()
    assert.notEqual(after.overview, headline)
    const withdrawn = await f.page('/updates')
    assert.isEmpty(withdrawn.editions)
  })

  test('expiry while the final insert is blocked rolls back the edition and permits a retry', async ({
    beyond: f,
    editor,
    assert,
  }) => {
    const { token } = await f.user()
    await f.submit(token)
    const barrier = await db.transaction()
    editor.beforeReturn = async () => {
      await db.rawQuery(
        "UPDATE editor_state SET expires_at=clock_timestamp()+interval '1 second' WHERE mission=?",
        [mission]
      )
      await barrier.rawQuery('LOCK TABLE editor_editions IN EXCLUSIVE MODE')
    }
    const worker = editor.run()
    try {
      const deadline = Date.now() + 5000
      while (true) {
        const {
          rows: [state],
        } = await barrier.rawQuery(
          `SELECT EXISTS(SELECT 1 FROM pg_locks WHERE relation='editor_editions'::regclass
             AND NOT granted AND mode='RowExclusiveLock') AS blocked,
             EXISTS(SELECT 1 FROM editor_state WHERE mission=? AND expires_at<clock_timestamp()) AS expired`,
          [mission]
        )
        if (state.blocked && state.expired) break
        if (Date.now() > deadline) throw new Error('Editor insert did not overlap lease expiry')
      }
    } finally {
      await barrier.rollback()
      await worker
    }
    const { editions, sync } = await f.page('/updates')
    assert.isEmpty(editions)
    assert.equal(sync.edition, '0')
    const pending = await db.from('editor_state').where({ mission }).firstOrFail()
    assert.equal(String(pending.processed), '0')
    editor.beforeReturn = undefined
    await editor.run()
    const retry = await f.page('/updates')
    assert.lengthOf(retry.editions, 1)
    const result = await f.page()
    assert.equal(result.sync.edition, '1')
  }).timeout(15000)
})
