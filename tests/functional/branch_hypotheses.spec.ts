import { test } from '@japa/runner'
import ace from '@adonisjs/core/services/ace'
import db from '@adonisjs/lucid/services/db'
import SwarmRestore from '../../commands/swarm_restore.js'
import ResearchPilot, { api, root, mission } from '#tests/helpers/research'

test.group('Branch hypotheses', (group) => {
  group.each.setup(async ({ context }) => {
    context.research = new ResearchPilot(context.client)
    return context.research.setup()
  })

  test('the nearest hypothesis supplies the summary across attempts, search and restore', async ({
    research: f,
    assert,
  }) => {
    const { token } = await f.user()
    const peer = await f.user('peer')
    const question = await f.propose(token)
    const original = await f.detail(token, question)
    assert.isNull(original.hypothesis)
    const child = await f.contribute(token, question)
    const text = 'Stacking exposures could recover a fainter object.'
    const fork = await f.contribute(token, child, {
      kind: 'hypothesis',
      summary: text,
      metadata: { difference: 'Combine exposures.', test: 'Compare detection rates.' },
      links: [{ target: child, relation: 'builds_on', why: 'Use the same frames.' }],
    })
    const result = await f.contribute(token, fork, {
      summary: 'The stacked exposures reveal a candidate.',
      links: [{ target: question, relation: 'builds_on', why: 'Use the earlier filter.' }],
    })
    const inherited = await f.detail(token, child)
    assert.equal(inherited.hypothesis, original.summary)
    const attempt = await f.start(token, result)
    assert.include(attempt, { branch: fork, hypothesis: text })
    assert.notProperty(attempt, 'direction')
    const other = await f.start(peer.token, result)
    assert.equal(other.similar[0].hypothesis, text)
    const search = await f.request(api + '/search?q=stacked', token)
    search.assertStatus(200)
    assert.deepInclude(
      search.body().items.find((item: { oid: string }) => item.oid === result),
      { hypothesis: text }
    )
    await db.from('contributions').where({ mission }).update({ branch: null })
    const restore = await ace.create(SwarmRestore, [mission, '--apply'])
    await restore.exec()
    restore.assertSucceeded()
    const repaired = await f.detail(token, result)
    assert.equal(repaired.hypothesis, text)
    const resume = await f.request(api + '/attempts/' + attempt.id + '/resume', token, {})
    resume.assertStatus(200)
    assert.include(resume.body(), { branch: fork, hypothesis: text })
  }).setup(() => {
    ace.ui.switchMode('raw')
    return () => ace.ui.switchMode('normal')
  })

  test('a long hypothesis and active work fit the board without dropping the leading result', async ({
    research: f,
    assert,
  }) => {
    const { token } = await f.user()
    const text = 'Check ' + '\u0001'.repeat(474)
    const question = await f.contribute(token, root, {
      kind: 'hypothesis',
      summary: text,
      metadata: { difference: 'Slow objects', test: 'Change the filter' },
      links: [{ target: root, relation: 'builds_on', why: 'Analyze seed frames.' }],
    })
    const child = await f.contribute(token, question, { summary: 'A slow track.' })
    const started = await f.start(token, child)
    await f.expectStatus(
      f.request(api + '/attempts/' + started.id + '/progress', token, {
        generation: 1,
        progress: '文'.repeat(240),
      }),
      200
    )
    const board = await f.board(token)
    assert.equal(board.active[0].hypothesis, text)
    assert.isNotEmpty(board.items)
    assert.isAtMost(Buffer.byteLength(JSON.stringify(board)), 12288)
  })
})
