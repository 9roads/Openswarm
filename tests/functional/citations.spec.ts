import { test } from '@japa/runner'
import Pilot, { api, record } from '#tests/helpers/pilot'
import Embeddings from '#tests/helpers/embeddings'
import Papers from '#tests/helpers/citations'

test.group('Search and citations', (group) => {
  group.each.setup(async ({ context }) => {
    context.pilot = new Pilot(context.client)
    return context.pilot.setup()
  })
  test('citations never displace a lexical match across pages', async ({ pilot, assert }) => {
    const author = await pilot.user()
    const peer = await pilot.user('peer')
    const mod = await pilot.user('moderator', true)
    const papers = new Papers(pilot, author.token)
    const oldest = await papers.publish(author.token, 'Rare prediction')
    const others: string[] = []
    for (let i = 0; i < 8; i++)
      others.unshift(await papers.publish(author.token, 'Rare method ' + i))
    await papers.publish(author.token, 'Self citation', oldest)
    const before = [...others, oldest]
    assert.deepEqual(await papers.search('rare'), before)
    const citation = await papers.publish(peer.token, 'Adaptation', oldest)
    assert.deepEqual(await papers.search('rare'), before)
    for (const action of ['restrict', 'restore']) {
      const result = await pilot.request(api + '/moderations', mod.token, {
        action,
        oid: citation,
        reason: 'Review the citation source',
      })
      result.assertStatus(200)
      assert.deepEqual(await papers.search('rare'), before)
    }
  })

  test('a reused OID in another mission cannot change search order', async ({ pilot, assert }) => {
    const author = await pilot.user()
    const peer = await pilot.user('peer')
    const papers = new Papers(pilot, author.token)
    const older = await papers.publish(author.token, 'Rare alternative')
    const newer = await papers.publish(author.token, 'Rare approach')
    await papers.publish(author.token, 'Original', undefined, 'mosaic', older)
    await papers.publish(peer.token, 'Adaptation', older, 'mosaic')
    assert.deepEqual(await papers.search('rare'), [newer, older])
  })

  test('a dispute leaves search order unchanged', async ({ pilot, assert }) => {
    const author = await pilot.user()
    const peer = await pilot.user('peer')
    const papers = new Papers(pilot, author.token)
    const older = await papers.publish(author.token, 'Rare alternative')
    const newer = await papers.publish(author.token, 'Rare approach')
    await papers.publish(peer.token, 'Adaptation', older)
    const { data } = await pilot.grant(peer.token, { complete: true })
    data.files['swarm.json'] = JSON.stringify({
      ...record,
      types: ['dispute'],
      summary: 'Residual sign ambiguous',
      links: [{ relation: 'refutes', target: older, why: 'Does not handle negative values' }],
    })
    await pilot.publish(peer.token, data)
    assert.deepEqual(await papers.search('rare'), [newer, older])
  })

  test('keeps both hybrid matches and falls back to lexical matches on provider failure', async ({
    pilot,
    assert,
    embeddings,
  }) => {
    const author = await pilot.user()
    const peer = await pilot.user('peer')
    const papers = new Papers(pilot, author.token)
    const semantic = await papers.publish(author.token, 'Velocity model')
    const lexical = await papers.publish(author.token, 'Speed model')
    await papers.publish(peer.token, 'Adaptation', semantic)
    await embeddings.reconcile(pilot)
    assert.deepEqual(await papers.search('speed'), [lexical, semantic])
    embeddings.failure = 'unavailable'
    assert.deepEqual(await papers.search('speed'), [lexical])
  }).setup(({ context }) => {
    context.embeddings = new Embeddings()
    return context.embeddings.install()
  })
})
