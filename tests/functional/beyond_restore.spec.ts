import { test } from '@japa/runner'
import ace from '@adonisjs/core/services/ace'
import db from '@adonisjs/lucid/services/db'
import SwarmRestore from '../../commands/swarm_restore.js'
import BeyondPilot, { mission, sample, sky } from '#tests/helpers/beyond'
import TestEditor, { headline } from '#tests/helpers/editor'

test.group('Beyond Neptune recovery', (group) => {
  group.each.setup(async ({ context }) => {
    context.beyond = new BeyondPilot(context.client)
    return context.beyond.setup()
  })

  group.each.setup(({ context }) => {
    context.editor = new TestEditor(context.beyond)
    return context.editor.setup()
  })

  group.each.setup(() => {
    ace.ui.switchMode('raw')
    return () => ace.ui.switchMode('normal')
  })

  test('one audit page withdraws multiple missing sources in one public revision', async ({
    beyond: f,
    editor,
    assert,
  }) => {
    const { token } = await f.user()
    const first = await f.submit(token, { summary: 'Tested mask variant A.' })
    await editor.run()
    const second = await f.submit(token, { summary: 'Compared mask variant B.' })
    await editor.due()
    await editor.run()
    const history = await f.page('/updates')
    assert.lengthOf(history.editions, 2)
    assert.equal(history.sync.edition, '2')
    const prefix = 'test/' + mission + '/refs/swarm/c/'
    f.repo.refs.delete(prefix + first)
    f.repo.refs.delete(prefix + second)
    const result = await f.internal('/internal/reconcile', { audit: true })
    result.assertStatus(200)
    const withdrawn = await f.page('/updates')
    assert.isEmpty(withdrawn.editions)
    assert.equal(withdrawn.sync.edition, '3')
    const retry = await f.internal('/internal/reconcile', { audit: true })
    retry.assertStatus(200)
    const current = await f.page()
    assert.equal(current.sync.edition, '3')
    assert.equal(current.sync.research, withdrawn.sync.research)
  })

  test('replay of a known object with up-to-date evidence finds no drift', async ({
    beyond: f,
  }) => {
    await f.knownObject()
    const clean = await ace.create(SwarmRestore, [mission])
    await clean.exec()
    clean.assertSucceeded()
    clean.assertLogMatches(/"changes": \[\s*\]/)
  })

  test('a dry run reports the missed identification without changing the public record', async ({
    beyond: f,
    editor,
    assert,
  }) => {
    const { original } = await f.missedIdentification()
    await editor.run()
    const before = await f.page()
    assert.equal(before.goals[0].found, 1)
    const history = await f.page('/updates')
    assert.include(await editor.inputs(history.editions[0].id), original)
    const dry = await ace.create(SwarmRestore, [mission])
    await dry.exec()
    dry.assertExitCode(1)
    dry.assertLogMatches(/"applied": false/)
    dry.assertLogMatches(/"changes": \[\s*"ranking"\s*\]/)
    const preview = await f.page()
    assert.equal(preview.sync.edition, before.sync.edition)
    assert.equal(preview.sync.research, before.sync.research)
    assert.deepEqual(preview.overview, before.overview)
    assert.deepEqual(preview.objectives, before.objectives)
  })

  test('applying a restore corrects the candidate count after identification', async ({
    beyond: f,
    assert,
  }) => {
    const { original, recovery } = await f.missedIdentification()
    const before = await f.page()
    assert.equal(before.goals[0].found, 1)
    const apply = await ace.create(SwarmRestore, [mission, '--apply'])
    await apply.exec()
    apply.assertSucceeded()
    apply.assertLogMatches(/"applied": true/)
    apply.assertLogMatches(/"changes": \[\s*"ranking"\s*\]/)
    const restored = await f.page()
    assert.equal(restored.goals[0].found, 0)
    assert.notEqual(restored.sync.research, before.sync.research)
    const challenged = await f.page('/research/' + original)
    const identification = await f.page('/research/' + recovery)
    assert.equal(challenged.entry.details.status, 'Disputed')
    assert.equal(identification.entry.details.status, 'Supported')
  })

  test('restore rebuilds investigation counts from completed public tips', async ({
    beyond: f,
    assert,
  }) => {
    const { token } = await f.user()
    await f.submit(token)
    await f.submit(token, { complete: false, summary: 'A partial analysis.' })
    await db.from('beyond_counts').where({ mission, metric: 'completed' }).delete()
    const repair = await ace.create(SwarmRestore, [mission, '--apply'])
    await repair.exec()
    repair.assertSucceeded()
    repair.assertLogMatches(/"applied": true/)
    const page = await f.page()
    assert.equal(page.numbers.completed.raw, 1)
  })

  test('a missing exposure index is repaired even when its displayed total is correct', async ({
    beyond: f,
    assert,
  }) => {
    const { token } = await f.user()
    const work = { inputs: [sample], observation: sky }
    await f.submit(token, work)
    await db.from('beyond_visits').where({ mission }).delete()
    const before = await f.page()
    assert.include(before.overview, 'one telescope image')

    const repair = await ace.create(SwarmRestore, [mission, '--apply'])
    await repair.exec()
    repair.assertSucceeded()
    repair.assertLogMatches(/"applied": true/)
    repair.assertLogMatches(/"changes": \[\s*"ranking"\s*\]/)
    await f.submit(token, { ...work, summary: 'A second reduction of the same exposure.' })
    const repeated = await f.page()
    assert.include(repeated.overview, 'one telescope image')
  })

  test('an orphan exposure from an incomplete backup cannot suppress the first real visit', async ({
    beyond: f,
    assert,
  }) => {
    const { token } = await f.user()
    await db.table('beyond_visits').insert({ mission, exposure: 'W84:VISIT-1' })
    const repair = await ace.create(SwarmRestore, [mission, '--apply'])
    await repair.exec()
    repair.assertSucceeded()
    repair.assertLogMatches(/"applied": true/)
    await f.submit(token, { inputs: [sample], observation: sky })
    const first = await f.page()
    assert.include(first.overview, 'one telescope image')
  })

  test('restore counts a multi-type algorithm once from its published record', async ({
    beyond: f,
    assert,
  }) => {
    const { token } = await f.user()
    await f.submit(token, { types: ['simulation', 'algorithm'] })
    await db.from('beyond_counts').where({ mission, metric: 'algorithms' }).delete()
    const before = await f.page()
    assert.equal(before.numbers.algorithms.raw, 0)
    const repair = await ace.create(SwarmRestore, [mission, '--apply'])
    await repair.exec()
    repair.assertSucceeded()
    const after = await f.page()
    assert.equal(after.numbers.algorithms.raw, 1)
  })

  test('restore removes a stale night and repairs the date range', async ({
    beyond: f,
    assert,
  }) => {
    const { token } = await f.user()
    await f.submit(token, { inputs: [sample], observation: sky })
    await db.table('beyond_nights').insert({ mission, day: '2002-01-01', reports: 1 })
    await db.from('beyond_counts').where({ mission, metric: 'nights' }).update({ amount: 2 })
    const beforeBoard = await f.board(token)
    assert.equal(beforeBoard.research.progress.objectives.spanDays, 6575)
    assert.equal(beforeBoard.research.progress.objectives.nights, 2)
    const repair = await ace.create(SwarmRestore, [mission, '--apply'])
    await repair.exec()
    repair.assertSucceeded()
    const afterBoard = await f.board(token)
    assert.equal(afterBoard.research.progress.objectives.spanDays, 1)
    assert.equal(afterBoard.research.progress.objectives.nights, 1)
  })

  test('an empty board loses a stale discovery total during restore', async ({
    beyond: f,
    assert,
  }) => {
    await db.table('beyond_counts').insert({ mission, metric: 'icy', amount: 1 })
    const before = await f.page()
    assert.equal(before.goals[0].found, 1)
    const repair = await ace.create(SwarmRestore, [mission, '--apply'])
    await repair.exec()
    repair.assertSucceeded()
    const restored = await f.page()
    assert.equal(restored.goals[0].found, 0)
  })

  test('a restore permanently withdraws the edition based on the superseded identification', async ({
    beyond: f,
    editor,
    assert,
  }) => {
    const { original, recovery } = await f.missedIdentification()
    await editor.run()
    const history = await f.page('/updates')
    assert.lengthOf(history.editions, 1)
    assert.include(await editor.inputs(history.editions[0].id), original)
    const archive = '/updates?edition=' + history.editions[0].id
    const apply = await ace.create(SwarmRestore, [mission, '--apply'])
    await apply.exec()
    apply.assertSucceeded()
    const restored = await f.page()
    assert.notEqual(restored.sync.edition, history.sync.edition)
    assert.notEqual(restored.update?.title, headline)
    const withdrawn = await f.page(archive)
    assert.isEmpty(withdrawn.editions)
    const moderator = await f.user('moderator', true)
    await f.moderate(moderator.token, 'restrict', { oid: recovery })
    const eligible = await f.page('/research/' + original)
    const currentArchive = await f.page(archive)
    const current = await f.page()
    assert.equal(eligible.entry.details.status, 'Supported')
    assert.isEmpty(currentArchive.editions)
    assert.notEqual(current.update?.title, headline)
  })
})
