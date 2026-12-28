import { test } from '@japa/runner'
import type { OpenChecks } from '#types/discovery'
import BeyondPilot, { api, pattern } from '#tests/helpers/beyond'

test.group('Beyond Neptune checklist', (group) => {
  group.each.setup(async ({ context }) => {
    context.beyond = new BeyondPilot(context.client)
    return context.beyond.setup()
  })

  test('a byte-limited preview still leads to every open claim exactly once', async ({
    beyond: f,
    assert,
  }) => {
    const author = await f.user()
    const reader = await f.user('reader')
    // Long multibyte summaries appear in both the first report and the live work.
    const hypothesis = await f.submit(author.token, {
      types: ['hypothesis'],
      scope: 'planet-nine',
      summary: '月'.repeat(360),
      metadata: { difference: 'Model the field edge.', test: 'Measure missing area.' },
    })
    const claims = []
    for (let i = 0; i < 7; i++) {
      const claim = { ...pattern, subject: '星'.repeat(239) + i }
      claims.push(
        await f.submit(author.token, {
          ...f.opening(claim, 'planet-nine'),
          base: hypothesis,
          links: [{ target: hypothesis, relation: 'tests', why: 'Measure the pattern.' }],
          summary: '軌'.repeat(479) + i,
        })
      )
    }
    await f.start(author.token, hypothesis, 'planet-nine')
    await f.start(reader.token, hypothesis, 'planet-nine')

    // Fit three active entries in the activity budget to force a partial preview.
    const peer = await f.user('peer')
    await f.start(peer.token, hypothesis, 'planet-nine')
    const first = await f.board(reader.token)
    const seen: OpenChecks[] = [...first.research.openChecks]
    assert.isAtLeast(seen.length, 1)
    assert.isBelow(seen.length, 4)
    let cursor = first.research.nextChecks
    while (cursor && seen.length <= claims.length) {
      const response = await f.request(api + '/explore?checks=' + cursor, reader.token)
      response.assertStatus(200)
      const { research } = response.body()
      assert.isNotEmpty(research.openChecks)
      seen.push(...research.openChecks)
      cursor = research.nextChecks
    }
    assert.isNull(cursor)
    assert.lengthOf(seen, claims.length)
    assert.sameMembers(
      seen.map((row) => row.source),
      claims
    )
  })
})
