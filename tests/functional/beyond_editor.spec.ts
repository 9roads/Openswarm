import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import config from '#config/editor'
import BeyondPilot, { mission, sample, survey } from '#tests/helpers/beyond'
import TestEditor, { edition, headline, skip } from '#tests/helpers/editor'

test.group('Beyond Neptune editorial safeguards', (group) => {
  group.each.setup(async ({ context }) => {
    context.beyond = new BeyondPilot(context.client)
    return context.beyond.setup()
  })

  group.each.setup(({ context }) => {
    context.editor = new TestEditor(context.beyond)
    return context.editor.setup()
  })

  test('an {reason} provider reply leaves the evidence pending for a valid retry')
    .with([
      { reason: 'empty', text: '' },
      { reason: 'invalid JSON', text: '{"version": 1' },
      { reason: 'oversized valid JSON', text: ' '.repeat(12 * 1024) + JSON.stringify(edition()) },
    ])
    .run(async ({ beyond: f, assert, editor }, { text }) => {
      const { token } = await f.user()
      const oid = await f.submit(token)
      editor.rawResponse = text
      await editor.run()
      const failed = await f.page('/updates')
      assert.isEmpty(failed.editions)
      editor.rawResponse = undefined
      await editor.due()
      await editor.run()
      const { editions } = await f.page('/updates')
      assert.lengthOf(editions, 1)
      assert.include(await editor.inputs(editions[0].id), oid)
    })

  test('a valid response without usage still publishes and counts against the budget', async ({
    beyond: f,
    editor,
    assert,
  }) => {
    const { token } = await f.user()
    config.dailyCalls = 1
    editor.tokens = undefined
    await f.submit(token)
    await editor.run()
    const run = await db.from('editor_runs').where({ mission }).firstOrFail()
    assert.isNull(run.tokens)
    await f.submit(token, { summary: 'A separate analysis of the control.' })
    await editor.due()
    await editor.run()
    assert.lengthOf(editor.prompts, 1)
    const history = await f.page('/updates')
    assert.lengthOf(history.editions, 1)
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

  test('a prompt still too large after compaction spends no call and retries the same source', async ({
    beyond: f,
    editor,
    assert,
  }) => {
    const { token } = await f.user()
    const oid = await f.submit(token)
    config.dailyCalls = 1
    const cap = config.maxBytes
    config.maxBytes = 128
    await editor.run()
    assert.isEmpty(editor.prompts)
    const pending = await f.page('/updates')
    assert.isEmpty(pending.editions)
    config.maxBytes = cap
    await editor.due()
    await editor.run()
    const result = await f.page('/updates')
    assert.include(await editor.inputs(result.editions[0].id), oid)
  })

  test('a change of {key} isolates the old cursor and editions but preserves provider spend')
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
      config.dailyCalls = 1
      const oid = await f.submit(token, { summary: 'A result under the new protocol.' })
      await editor.run()
      assert.lengthOf(editor.prompts, 1)
      const pending = await db.from('editor_state').where({ mission }).firstOrFail()
      assert.equal(String(pending.processed), '0')
      config.dailyCalls = 2
      editor.output = edition()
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
    editor.output = { headline, items }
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
