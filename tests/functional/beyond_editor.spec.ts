import { editorExamples } from '#missions/beyond-neptune/editor_examples'
import { editorPrompt } from '#missions/beyond-neptune/editor_prompt'
import { Secret } from '@adonisjs/core/helpers'
import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import config from '#config/editor'
import BeyondPilot, { api, mission, sample, survey } from '#tests/helpers/beyond'
import TestEditor, {
  edition,
  fieldStory,
  headline,
  journalSources,
  readingFor,
  subtitle,
  skip,
  invitation,
  screeningInvitation,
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

  test('editor registration without JSON returns {status} for {slug}')
    .with([
      { slug: 'unknown', status: 404 },
      { slug: mission, status: 422 },
    ])
    .run(async ({ client }, { slug, status }) => {
      const response = await client
        .post('/api/v1/missions/' + slug + '/editors')
        .header('accept', 'application/json')
        .bearerToken(invitation)
        .form({ scope: 'editorial' })
      response.assertStatus(status)
    })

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
    const reviewer = await editor.join('screening')
    config.invites.get(mission)!.editorial = new Secret(rotated)
    const unaffected = await f.request(queue, reviewer)
    unaffected.assertStatus(200)
    unaffected.assertBody({ tasks: [] })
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

  test('the invitation determines the scope even if the caller asks for other tasks', async ({
    beyond: f,
    editor,
  }) => {
    const token = await editor.join('screening', {
      scope: 'editorial',
      tasks: ['journal', 'highlights'],
    })
    const denied = await f.request(reservations, token, { task: 'highlights' })
    denied.assertStatus(403)
  })

  test('duplicate invitations fail closed and removing one scope leaves the other available', async ({
    beyond: f,
    editor,
  }) => {
    const editorial = await editor.join()
    const secrets = config.invites.get(mission)!
    secrets.screening = new Secret(invitation)
    const ambiguous = await f.request(api + '/editors', invitation, {})
    ambiguous.assertStatus(403)
    const disabled = await f.request(queue, editorial)
    disabled.assertStatus(403)
    secrets.screening = undefined
    const enabled = await f.request(queue, editorial)
    enabled.assertStatus(200)
    const unavailable = await f.request(api + '/editors', screeningInvitation, {})
    unavailable.assertStatus(403)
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
      const reservation = await f.request(reservations, other, { task: 'journal' })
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
      tokens.map((token) => f.request(reservations, token, { task: 'journal' }))
    )
    assert.sameMembers(
      results.map((r) => r.status()),
      [201, 409]
    )
    const winner = results.findIndex((r) => r.status() === 201)
    const [owner, other] = [tokens[winner], tokens[1 - winner]]
    const { id, expiresAt, input, schema } = results[winner].body()
    assert.isAbove(Date.parse(expiresAt), Date.now() + 14 * 60000)
    assert.notProperty(input, 'facts')
    assert.isAtMost(Date.parse(input.from), Date.parse(input.until))
    assert.equal(schema.properties.title.type[0], 'string')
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
    const next = await f.request(reservations, other, { task: 'journal' })
    next.assertStatus(201)
    assert.notEqual(next.body().id, id)
    const stale = await f.request(path + '/submissions', owner, edition())
    stale.assertStatus(409)
    const done = await f.request(reservations + '/' + next.body().id + '/submissions', other, {
      ...skip,
      reading: readingFor(next.body().id),
    })
    done.assertBodyContains({ outcome: 'skipped' })
    const archive = await f.page('/updates')
    assert.isEmpty(archive.editions)
  })

  test('each journal starts with the essay and includes the mission’s cover brief and limits', async ({
    beyond: f,
    editor,
    assert,
  }) => {
    const { token } = await f.user()
    await f.submit(token)
    const journal = await f.request(reservations, await editor.join(), { task: 'journal' })
    journal.assertStatus(201)
    const { instructions, schema } = journal.body()
    assert.match(instructions, /^Before writing each mission update, read Paul Graham/)
    assert.include(instructions, 'https://paulgraham.com/useful.html')
    assert.include(instructions, 'openswarm editor reading --mission beyond-neptune --reservation')
    assert.include(instructions, '--reading <receipt>')
    assert.include(instructions, '600 characters')
    assert.equal(schema.properties.title.maxLength, 56)
    assert.equal(schema.properties.subtitle.maxLength, 160)
    assert.equal(schema.properties.items.items.properties.description.maxLength, 600)
    assert.equal(schema.properties.highlights.items.properties.description.maxLength, 160)
    assert.include(instructions, 'no astronomy background')
    assert.include(instructions, 'optional orbital bands')
  })

  test('a {kind} essay receipt cannot register journal sources')
    .with(['missing', 'previous', 'incorrect', 'malformed'].map((kind) => ({ kind })))
    .run(async ({ beyond: f, editor, client }, { kind }) => {
      const { token } = await f.user()
      const oids = [await f.submit(token)]
      const old = await editor.reserve()
      const released = await client.delete(old.path).bearerToken(old.token)
      released.assertStatus(204)
      const current = await editor.reserve()
      const readings: Record<string, string | undefined> = {
        missing: undefined,
        previous: readingFor(old.id),
        incorrect: 'a'.repeat(64),
        malformed: 'invalid',
      }
      const rejected = await f.request(current.path + '/sources', current.token, {
        oids,
        reading: readings[kind],
      })
      rejected.assertStatus(422)
      if (kind === 'malformed')
        rejected.assertBodyContains({ errors: [{ field: 'reading', rule: 'regex' }] })
      else rejected.assertBodyContains({ error: 'journal_reading_required' })
      const draft = await f.request(current.path + '/submissions', current.token, edition())
      draft.assertBodyContains({ error: 'missing_research_sources' })
    })

  test('a {kind} receipt on a journal skip leaves pending research available')
    .with([{ kind: 'missing' }, { kind: 'incorrect' }, { kind: 'previous' }])
    .run(async ({ beyond: f, editor, client }, { kind }) => {
      const { token } = await f.user()
      await f.submit(token)
      const old = await editor.reserve()
      const release = await client.delete(old.path).bearerToken(old.token)
      release.assertStatus(204)
      const current = await editor.reserve()
      const readings: Record<string, string | undefined> = {
        missing: undefined,
        incorrect: 'a'.repeat(64),
        previous: readingFor(old.id),
      }
      const rejected = await f.request(current.path + '/submissions', current.token, {
        ...skip,
        reading: readings[kind],
      })
      rejected.assertStatus(422)
      rejected.assertBodyContains({ error: 'journal_reading_required' })
      const released = await client.delete(current.path).bearerToken(current.token)
      released.assertStatus(204)
      const result = await editor.run()
      result.assertBodyContains({ outcome: 'published' })
    })

  test('a reading receipt stays private when the editor publishes', async ({
    beyond: f,
    editor,
    assert,
  }) => {
    const { token } = await f.user()
    const oids = [await f.submit(token)]
    const current = await editor.reserve()
    const accepted = await f.request(
      current.path + '/sources',
      current.token,
      journalSources(current.id, oids)
    )
    accepted.assertStatus(200)
    const published = await f.request(current.path + '/submissions', current.token, edition())
    published.assertBodyContains({ outcome: 'published' })
    const page = await f.page()
    assert.equal(page.update.id, current.id)
    assert.notInclude(JSON.stringify(page), readingFor(current.id))
  })

  test('a journal lease with an obsolete brief can only be released', async ({
    beyond: f,
    editor,
    client,
    cleanup,
  }) => {
    const { token } = await f.user()
    const oids = [await f.submit(token)]
    const job = await editor.reserve()
    const sources = journalSources(job.id, oids)
    const selected = await f.request(job.path + '/sources', job.token, sources)
    selected.assertStatus(200)
    const previous = editorPrompt.version.journal
    cleanup(() => {
      editorPrompt.version.journal = previous
    })
    editorPrompt.version.journal++
    const research = await f.request(job.path + '/research?view=changes', job.token)
    research.assertStatus(409)
    research.assertBodyContains({ error: 'reservation_unavailable' })
    const stale = await f.request(job.path + '/submissions', job.token, edition())
    stale.assertStatus(409)
    const retry = await f.request(job.path + '/sources', job.token, sources)
    retry.assertStatus(409)
    const released = await client.delete(job.path).bearerToken(job.token)
    released.assertStatus(204)
    const published = await editor.run()
    published.assertStatus(200)
  })

  test('a highlights reservation includes all six card examples', async ({
    beyond: f,
    editor,
    assert,
  }) => {
    const { token } = await f.user()
    await f.submit(token)
    const editorToken = await editor.join()
    const cards = await f.request(reservations, editorToken, { task: 'highlights' })
    cards.assertStatus(201)
    assert.notInclude(cards.body().instructions, 'optional orbital bands')
    assert.notInclude(cards.body().instructions, 'editor reading')
    const examples = editorExamples.filter((svg) => cards.body().instructions.includes(svg))
    assert.lengthOf(examples, 6)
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
      ['journal', 'highlights']
    )
    const [daily, cards] = await Promise.all([
      f.request(reservations, a, { task: 'journal' }),
      f.request(reservations, b, { task: 'highlights' }),
    ])
    daily.assertStatus(201)
    cards.assertStatus(201)
    assert.lengthOf(cards.body().slots, 9)
    assert.include(cards.body().instructions, 'Featured methods')
    const post = (id: string, token: string, body: object) =>
      f.request(reservations + '/' + id + '/submissions', token, body)
    const select = (id: string, token: string, oids: string[]) =>
      f.request(
        reservations + '/' + id + '/sources',
        token,
        id === cards.body().id ? { oids } : journalSources(id, oids)
      )
    const invalid = await post(cards.body().id, b, edition())
    invalid.assertStatus(422)
    const missing = await post(daily.body().id, a, edition())
    missing.assertStatus(422)
    const added = await f.submit(author.token, { summary: 'Another independent run.' })
    const wrongOwner = await select(daily.body().id, b, [first])
    wrongOwner.assertStatus(409)
    const tooNew = await select(daily.body().id, a, [added])
    tooNew.assertStatus(422)
    const chosen = await select(daily.body().id, a, [first])
    chosen.assertStatus(200)
    const sameSelection = await select(daily.body().id, a, [first])
    sameSelection.assertStatus(200)
    const anotherSelection = await select(daily.body().id, a, [added])
    anotherSelection.assertBodyContains({ error: 'sources_already_selected' })
    const cardsSelection = await select(cards.body().id, b, [first])
    cardsSelection.assertStatus(200)
    const update = await post(daily.body().id, a, edition())
    update.assertStatus(200)
    assert.deepEqual(await editor.inputs(update.body().id), [first])
    const replay = await post(daily.body().id, a, edition())
    replay.assertStatus(409)
    const featured = await post(cards.body().id, b, {
      ...skip,
      highlights: [
        method,
        { ...method, slot: 'lesson1', title: 'Testing a new technique' },
        { ...method, slot: 'question1', title: 'Could we spot a fainter object?' },
      ],
    })
    featured.assertStatus(200)
    const research = await f.page('/research')
    const history = await f.page('/updates')
    assert.lengthOf(research.board.highlights, 3)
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
    const next = await f.request(reservations, a, { task: 'journal' })
    next.assertStatus(201)
    const tooOld = await select(next.body().id, a, [first])
    tooOld.assertStatus(422)
    const choice = await select(next.body().id, a, [added])
    choice.assertStatus(200)
    const submitted = await post(next.body().id, a, edition())
    assert.deepEqual(await editor.inputs(submitted.body().id), [added])
  })

  test('only the holder can browse and hidden reports never become editorial sources', async ({
    beyond: f,
    editor,
    assert,
  }) => {
    const author = await f.user()
    const mod = await f.user('moderator', true)
    const oid = await f.submit(author.token)
    const token = await editor.join()
    const other = await editor.join()
    const lease = await f.request(reservations, token, { task: 'journal' })
    const path = reservations + '/' + lease.body().id
    const read = path + '/research?view=reports'
    const denied = await f.request(read, other)
    denied.assertStatus(409)
    const participant = await f.request(read, author.token)
    participant.assertStatus(403)
    await f.moderate(mod.token, 'restrict', { oid })
    const hidden = await f.request(read, token)
    hidden.assertStatus(200)
    assert.isEmpty(hidden.body().reports)
    const disallowed = await f.request(
      path + '/sources',
      token,
      journalSources(lease.body().id, [oid])
    )
    disallowed.assertStatus(422)
    const { data } = await f.grant(author.token, { complete: true })
    await f.publish(author.token, data)
    const foreign = await f.request(
      path + '/sources',
      token,
      journalSources(lease.body().id, [data.tip])
    )
    foreign.assertStatus(422)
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
    const task = await f.request(reservations, token, { task: 'journal' })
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

  test('the board only publishes highlights for the active prompt', async ({
    beyond: f,
    editor,
    assert,
    cleanup,
  }) => {
    const { token } = await f.user()
    await f.submit(token)
    editor.output = { ...skip, highlights: [method] }
    const result = await editor.run('highlights')
    result.assertStatus(200)
    const current = await f.page('/research')
    assert.equal(current.board.highlights[0].title, method.title)
    const previous = editorPrompt.version.highlights
    cleanup(() => {
      editorPrompt.version.highlights = previous
    })
    editorPrompt.version.highlights++
    const { board } = await f.page('/research')
    assert.isEmpty(board.highlights)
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
    await editor.run('highlights')
    const research = await f.page('/research')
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
    await editor.run('highlights')
    const prompt = JSON.parse(editor.prompts[2])
    assert.deepEqual(prompt.context.highlights[0].sources, [first])
    assert.notProperty(prompt.context.highlights[0], 'drawing')
    assert.notInclude(editor.prompts[2], '<svg')
    const retained = await f.page('/research')
    assert.deepEqual(retained.board.highlights, [card])
    const third = await f.submit(peer.token, {
      summary: 'Aligned the second visit with the first.',
    })
    editor.sources = [third, first]
    editor.output = {
      ...skip,
      highlights: [{ ...method, title: 'Aligning two visits', sources: ['S1', 'S2'] }],
    }
    await editor.due()
    await editor.run('highlights')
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
    await editor.run('highlights')
    const original = await f.page('/research')
    assert.lengthOf(original.board.highlights, 1)
    await f.submit(token, { summary: 'The comparison is complete.' })
    editor.output = { ...skip, retire: ['question1'] }
    await editor.due()
    await editor.run('highlights')
    const retired = await f.page('/research')
    assert.isEmpty(retired.board.highlights)
    const archive = await f.page('/updates')
    assert.isEmpty(archive.editions)
    const filtered = await f.page('/research?reportType=analysis')
    assert.isNull(filtered.board)
    assert.lengthOf(filtered.rows, 2)
    const failures = await f.page('/research?reportType=failure')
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
    await editor.run('highlights')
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

  test('a journal requires original validated cover art and permits correction on the same lease', async ({
    beyond: f,
    editor,
    assert,
  }) => {
    const { token } = await f.user()
    await f.submit(token)
    editor.output = { ...edition(), cover: null }
    const missing = await editor.run()
    missing.assertStatus(422)
    editor.output = {
      ...edition(),
      cover: edition().cover.replace('<circle', '<circle onload="bad()"'),
    }
    const invalid = await editor.retry()
    invalid.assertStatus(422)
    invalid.assertBodyContains({ error: 'invalid_illustration', slot: 'cover' })
    const empty = await f.page('/updates')
    assert.isEmpty(empty.editions)
    editor.output = edition()
    const corrected = await editor.retry()
    corrected.assertStatus(200)
    const {
      editions: [story],
    } = await f.page('/updates')
    const home = await f.page()
    assert.deepEqual(story.drawing, home.update.drawing)
    assert.isAbove(story.drawing.shapes.length, 3)
    assert.notInclude(JSON.stringify(story), '<svg')
  })

  test('an invalid drawing leaves the reservation open for a corrected submission', async ({
    beyond: f,
    editor,
    assert,
  }) => {
    const { token } = await f.user()
    await f.submit(token, { summary: 'Aligned images using stars.' })
    editor.output = { ...skip, highlights: [method] }
    await editor.run('highlights')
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
    const invalid = await editor.run('highlights')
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
      const response = await editor.run('highlights')
      response.assertStatus(422)
      const rejected = await f.page('/research')
      assert.isEmpty(rejected.board.highlights)
      const history = await f.page('/updates')
      assert.isEmpty(history.editions)
    })

  test('editor browsing and source selection agree on the first eligible copy', async ({
    beyond: f,
    editor,
    assert,
  }) => {
    const author = await f.user()
    const first = await f.submit(author.token)
    const copy = await f.submit(author.token, { summary: 'A second publication.' })
    // Model two distinct Git receipts with the same author and manifest.
    await db.from('beyond_reports').where({ mission }).whereIn('oid', [first, copy]).update({
      content_key: 'shared',
    })
    const token = await editor.join()
    const job = await f.request(reservations, token, { task: 'journal' })
    const path = reservations + '/' + job.body().id
    const page = await f.request(path + '/research?view=changes', token)
    page.assertStatus(200)
    assert.deepEqual(
      page.body().reports.map((row: { oid: string }) => row.oid),
      [first]
    )
    const rejected = await f.request(
      path + '/sources',
      token,
      journalSources(job.body().id, [copy])
    )
    rejected.assertBodyContains({ error: 'unknown_research_source' })
    const accepted = await f.request(
      path + '/sources',
      token,
      journalSources(job.body().id, [first])
    )
    accepted.assertStatus(200)
  })

  test('changes page through the reservation newest first without repeating a report', async ({
    beyond: f,
    editor,
    assert,
  }) => {
    const author = await f.user()
    const first = await f.submit(author.token)
    const second = await f.submit(author.token, { summary: 'Other result.' })
    config.pageSize = 1
    const { token, path } = await editor.reserve()
    const changes = path + '/research?view=changes'
    const latest = await f.request(changes, token)
    latest.assertStatus(200)
    assert.lengthOf(latest.body().reports, 1)
    assert.equal(latest.body().reports[0].oid, second)
    const older = await f.request(changes + '&before=' + latest.body().next, token)
    older.assertStatus(200)
    assert.lengthOf(older.body().reports, 1)
    assert.equal(older.body().reports[0].oid, first)
    assert.isNull(older.body().next)
  })

  test('changes exclude earlier editions and publications after reservation', async ({
    beyond: f,
    editor,
    assert,
  }) => {
    const author = await f.user()
    await f.submit(author.token)
    const previous = await editor.run()
    previous.assertStatus(200)
    await editor.due()
    const fresh = await f.submit(author.token, { summary: 'Current observation.' })
    config.pageSize = 1
    const { token, path } = await editor.reserve()
    await f.submit(author.token, { summary: 'Next observation.' })
    const changes = await f.request(path + '/research?view=changes', token)
    changes.assertStatus(200)
    assert.deepEqual(
      changes.body().reports.map((r: { oid: string }) => r.oid),
      [fresh]
    )
    assert.isNull(changes.body().next)
  })

  test('changes before the first event have no continuation', async ({ beyond: f, editor }) => {
    const author = await f.user()
    await f.submit(author.token)
    const { token, path } = await editor.reserve()
    const changes = await f.request(path + '/research?view=changes&before=1', token)
    changes.assertStatus(200)
    changes.assertBody({ reports: [], next: null })
  })

  test('an empty discovery page advances past a full window of other publications', async ({
    beyond: f,
    editor,
    assert,
  }) => {
    const author = await f.user()
    const first = await f.submit(author.token, {
      claim: survey,
      inputs: [sample],
      scope: 'planet-nine',
    })
    const second = await f.submit(author.token, {
      claim: { ...survey, subject: 'Survey B' },
      inputs: [sample],
      scope: 'planet-nine',
      summary: 'Another calibrated search.',
    })
    config.pageSize = 2
    await f.submit(author.token, { summary: 'Tested another field.' })
    await f.submit(author.token, { summary: 'Tested the control sample.' })
    const { token, path } = await editor.reserve()
    const discoveries = path + '/research?view=discoveries'
    const latest = await f.request(discoveries, token)
    latest.assertStatus(200)
    assert.isEmpty(latest.body().reports)
    assert.isString(latest.body().next)
    const older = await f.request(discoveries + '&before=' + latest.body().next, token)
    older.assertStatus(200)
    assert.deepEqual(
      older.body().reports.map((r: { oid: string }) => r.oid),
      [second, first]
    )
    assert.isNull(older.body().next)
  })

  test('a discovery can be found by objective, report type, keyword and inclusive UTC day', async ({
    beyond: f,
    editor,
    assert,
  }) => {
    const author = await f.user()
    const first = await f.submit(author.token, {
      claim: survey,
      inputs: [sample],
      scope: 'planet-nine',
      summary: 'Tested winter fields.',
      types: ['simulation', 'analysis'],
    })
    const { token, path, input } = await editor.reserve()
    const date = input.from.slice(0, 10)
    const matches = await f.request(
      path +
        '/research?view=discoveries&q=winter&scope=planet-nine&reportType=analysis&from=' +
        date +
        '&until=' +
        date,
      token
    )
    matches.assertStatus(200)
    assert.deepEqual(matches.body().reports[0].types, ['simulation', 'analysis'])
    assert.deepEqual(
      matches.body().reports.map((r: { oid: string }) => r.oid),
      [first]
    )
  })

  test('a discovery outside the {$self} filter is excluded')
    .with([
      'scope=icy-bodies',
      'reportType=hypothesis',
      'q=summer',
      'from=2100-01-01',
      'until=2000-01-01',
    ])
    .run(async ({ beyond: f, editor, assert }, filter) => {
      const author = await f.user()
      await f.submit(author.token, {
        claim: survey,
        inputs: [sample],
        scope: 'planet-nine',
        summary: 'Tested winter fields.',
      })
      const { token, path } = await editor.reserve()
      const response = await f.request(path + '/research?view=discoveries&' + filter, token)
      response.assertStatus(200)
      assert.isEmpty(response.body().reports)
      assert.isNull(response.body().next)
    })

  test('the reports view excludes reports after the requested day', async ({
    beyond: f,
    editor,
    assert,
  }) => {
    const author = await f.user()
    await f.submit(author.token)
    const { token, path } = await editor.reserve()
    const past = await f.request(path + '/research?view=reports&until=2000-01-01', token)
    past.assertStatus(200)
    assert.isEmpty(past.body().reports)
    assert.isNull(past.body().next)
  })

  test('an unknown mission objective is a validation error', async ({ beyond: f, editor }) => {
    const author = await f.user()
    await f.submit(author.token)
    const { token, path } = await editor.reserve()
    const response = await f.request(path + '/research?view=reports&scope=planet-ten', token)
    response.assertStatus(422)
    response.assertBodyContains({ errors: [{ field: 'scope' }] })
  })

  test('a daily story uses only the source the editor selected', async ({
    beyond: f,
    editor,
    assert,
  }) => {
    const author = await f.user()
    const first = await f.submit(author.token)
    await f.submit(author.token, { summary: 'Other result.' })
    const { token, path, id } = await editor.reserve()
    const selected = await f.request(path + '/sources', token, journalSources(id, [first]))
    selected.assertStatus(200)
    assert.isTrue(selected.body().facts[0].fresh)
    const published = await f.request(path + '/submissions', token, edition())
    published.assertStatus(200)
    assert.deepEqual(await editor.inputs(id), [first])
  })

  test('a completed reservation no longer permits browsing', async ({ beyond: f, editor }) => {
    const author = await f.user()
    await f.submit(author.token)
    const { token, path, id } = await editor.reserve()
    const finished = await f.request(path + '/submissions', token, {
      ...skip,
      reading: readingFor(id),
    })
    finished.assertStatus(200)
    const expired = await f.request(path + '/research?view=changes', token)
    expired.assertStatus(409)
  })

  test('new research updates live counts without replacing the daily article', async ({
    beyond: f,
    editor,
    assert,
  }) => {
    const { token } = await f.user()
    await f.submit(token)
    const first = await editor.run()
    await f.submit(token, { summary: 'Another public comparison.' })
    const page = await f.page()
    assert.isNull(page.overview)
    assert.equal(page.numbers.completed.raw, 2)
    assert.equal(page.update.id, first.body().id)
  })

  test('only the latest eligible story has sections on the homepage', async ({
    beyond: f,
    editor,
    assert,
  }) => {
    const author = await f.user()
    const mod = await f.user('moderator', true)
    const stories = []
    for (const field of ['north', 'south', 'west', 'east']) {
      const source = await f.submit(author.token, { summary: 'Compared the ' + field + ' field.' })
      await editor.due()
      const article = fieldStory(field)
      editor.output = article
      const result = await editor.run()
      stories.unshift({ source, id: result.body().id, article })
    }
    const page = await f.page()
    assert.deepEqual(
      [page.update.id, ...page.earlier.map((row: { id: string }) => row.id)],
      stories.slice(0, 3).map((s) => s.id)
    )
    for (const card of page.earlier)
      assert.sameMembers(Object.keys(card), ['id', 'date', 'title', 'drawing'])
    const archive = await f.page('/updates')
    assert.lengthOf(archive.editions, 4)
    for (const [index, story] of stories.entries()) {
      const { title, subtitle: sub, items } = story.article
      const latest = await f.page()
      for (const row of [archive.editions[index], latest.update]) {
        assert.equal(row.id, story.id)
        assert.equal(row.title, title)
        assert.equal(row.subtitle, sub)
        assert.deepEqual(row.items, items)
      }
      await f.moderate(mod.token, 'restrict', { oid: story.source })
    }
    const empty = await f.page()
    assert.isNull(empty.update)
    assert.isEmpty(empty.earlier)
  })

  test('journal browsing continues to the eleventh edition by offset', async ({
    beyond: f,
    editor,
    assert,
  }) => {
    const author = await f.user()
    const months = [
      'January',
      'February',
      'March',
      'April',
      'May',
      'June',
      'July',
      'August',
      'September',
      'October',
      'November',
    ]
    const articles = months.map(fieldStory)
    for (const story of articles) {
      await f.submit(author.token, { summary: story.title })
      await editor.due()
      editor.output = story
      await editor.run()
    }
    const { token, path } = await editor.reserve('highlights')
    const journal = path + '/research?view=journal'
    const latest = await f.request(journal, token)
    latest.assertStatus(200)
    const rows = articles.map(({ title, subtitle: sub, items }) => ({
      title,
      subtitle: sub,
      items,
    }))
    assert.lengthOf(latest.body().editions, 10)
    latest.assertBodyContains({ editions: rows.slice(1).reverse() })
    assert.equal(latest.body().nextOffset, 10)
    const older = await f.request(journal + '&offset=' + latest.body().nextOffset, token)
    older.assertStatus(200)
    assert.lengthOf(older.body().editions, 1)
    older.assertBodyContains({ editions: [rows[0]] })
    assert.isNull(older.body().nextOffset)
  }).timeout(15000)

  test('a source list rejected by {rule} leaves the reservation open for a valid selection')
    .with([
      { rule: 'array.minLength', list: () => [] },
      { rule: 'distinct', list: (oid: string) => [oid, oid] },
      { rule: 'regex', list: () => ['bad-oid'] },
      {
        rule: 'array.maxLength',
        list: () => Array.from({ length: 28 }, (_, i) => String(i).padStart(40, '0')),
      },
    ])
    .run(async ({ beyond: f, editor }, { rule, list }) => {
      const author = await f.user()
      const oid = await f.submit(author.token)
      const { token, path, id } = await editor.reserve()
      const invalid = await f.request(path + '/sources', token, journalSources(id, list(oid)))
      invalid.assertStatus(422)
      invalid.assertBodyContains({ errors: [{ rule }] })
      const selected = await f.request(path + '/sources', token, journalSources(id, [oid]))
      selected.assertStatus(200)
      selected.assertBodyContains({ facts: [{ id: 'S1', fresh: true }] })
    })

  test('a selection over the byte limit can be retried with fewer sources on the same lease', async ({
    beyond: f,
    editor,
  }) => {
    const author = await f.user()
    const first = await f.submit(author.token, { summary: 'A short result.' })
    const second = await f.submit(author.token, { summary: 'Testing the signal. '.repeat(12) })
    const { token, path, id } = await editor.reserve()
    config.maxBytes = 256
    const rejected = await f.request(path + '/sources', token, journalSources(id, [second, first]))
    rejected.assertStatus(422)
    rejected.assertBodyContains({ error: 'select_fewer_sources' })
    const selected = await f.request(path + '/sources', token, journalSources(id, [first]))
    selected.assertStatus(200)
    selected.assertBodyContains({ facts: [{ id: 'S1', summary: 'A short result.' }] })
  })

  test('one daily review summarizes the full graph and lets the editor select earlier work', async ({
    beyond: f,
    editor,
    assert,
  }) => {
    const { token } = await f.user()
    const first = await f.submit(token, { summary: 'First look at the winter fields.' })
    await editor.run()
    const second = await f.submit(token, {
      summary: 'Earlier image from the same field.',
      types: ['simulation', 'algorithm'],
      scope: 'planet-nine',
      links: [{ target: first, relation: 'builds_on', why: 'Compare the earlier field.' }],
    })
    await f.submit(token, {
      scope: 'planet-nine',
      types: ['algorithm', 'simulation'],
      summary: 'Tested an alternative method.',
    })
    for (let i = 0; i < 3; i++) await f.submit(token, { summary: 'Analyzed another field ' + i })
    config.pageSize = 2
    editor.sources = [second, first]
    await editor.run()
    assert.lengthOf(editor.prompts, 1)
    await editor.due()
    editor.output = edition()
    await editor.run()
    assert.lengthOf(editor.prompts, 2)
    const { context, facts } = JSON.parse(editor.prompts[1])
    assert.lengthOf(facts, 2)
    assert.isFalse(facts[1].fresh)
    assert.equal(facts[0].scope, 'planet-nine')
    assert.deepEqual(facts[0].types, ['simulation', 'algorithm'])
    assert.deepInclude(context.graph, {
      scope: 'planet-nine',
      byType: { algorithm: 2, simulation: 2 },
      reports: 2,
    })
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
    editor.sources = [followup, source]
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

  test('an oversized assignment releases its lease for retry', async ({
    beyond: f,
    editor,
    assert,
  }) => {
    const { token } = await f.user()
    const oid = await f.submit(token)
    const cap = config.maxBytes
    config.maxBytes = 128
    const refused = await editor.run('journal', 503)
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

  test('a protocol change isolates the old cursor and editions from the new task', async ({
    beyond: f,
    assert,
    editor,
  }) => {
    const previous = { version: 99 }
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
    assert.notEqual(page.update?.title, headline)
    const oid = await f.submit(token, { summary: 'A result under the new protocol.' })
    await editor.run()
    assert.lengthOf(editor.prompts, 2)
    assert.notInclude(editor.prompts[1], headline)
    const { editions } = await f.page('/updates')
    assert.lengthOf(editions, 1)
    assert.include(await editor.inputs(editions[0].id), oid)
  })

  test('editions from a different prompt stay out of public history and editor inputs', async ({
    beyond: f,
    editor,
    assert,
    cleanup,
  }) => {
    const { token } = await f.user()
    const source = await f.submit(token)
    await editor.run()
    const archive = await f.page('/updates')
    const { id } = archive.editions[0]
    const previous = editorPrompt.version.journal
    cleanup(() => {
      editorPrompt.version.journal = previous
    })
    editorPrompt.version.journal++
    const direct = await f.page('/updates?edition=' + id)
    assert.isEmpty(direct.editions)
    const history = await f.page('/updates')
    assert.isEmpty(history.editions)
    const page = await f.page()
    assert.notEqual(page.update?.title, headline)
    await f.submit(token, {
      summary: 'A check of the calibration.',
      links: [{ target: source, relation: 'builds_on', why: 'Repeat the analysis.' }],
    })
    await editor.due()
    await editor.run()
    assert.notInclude(editor.prompts[1], headline)
    const current = await f.page('/updates')
    assert.lengthOf(current.editions, 1)
    assert.notEqual(current.editions[0].id, id)
  })

  test('a mission update accepts the full title, subtitle and section limits', async ({
    beyond: f,
    editor,
    assert,
  }) => {
    const { token } = await f.user()
    await f.submit(token)
    const article = {
      ...edition(),
      title: 'A'.repeat(56),
      subtitle: 'B'.repeat(160),
      items: [{ title: 'C'.repeat(56), description: 'D'.repeat(600) }],
    }
    editor.output = article
    const response = await editor.run()
    response.assertStatus(200)
    const home = await f.page()
    const archive = await f.page('/updates')
    for (const row of [home.update, archive.editions[0]]) {
      assert.equal(row.title, article.title)
      assert.equal(row.subtitle, article.subtitle)
      assert.deepEqual(row.items, article.items)
    }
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
    assert.equal(page.update?.title, headline)
    assert.equal(page.update?.subtitle, subtitle)
    assert.isNull(page.overview)
    assert.notProperty(page, 'finding')
    assert.notProperty(page, 'items')
    const archive = await f.page('/updates')
    assert.deepEqual(archive.editions[0].items, items)
    assert.sameMembers(await editor.inputs(archive.editions[0].id), sources)
    assert.notInclude(JSON.stringify(archive), sources[0])
    await f.moderate(moderator.token, 'restrict', { oid: sources[2] })
    const after = await f.page()
    assert.notEqual(after.update?.title, headline)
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
