import { test } from '@japa/runner'
import ace from '@adonisjs/core/services/ace'
import SwarmRestore from '../../commands/swarm_restore.js'
import db from '@adonisjs/lucid/services/db'
import Pilot, { api, record } from '#tests/helpers/pilot'
import Embeddings, { failures } from '#tests/helpers/embeddings'

test.group('Hybrid search', (group) => {
  group.each.setup(async ({ context }) => {
    context.pilot = new Pilot(context.client)
    return context.pilot.setup()
  })
  group.each.setup(({ context }) => {
    context.embeddings = new Embeddings()
    return context.embeddings.install()
  })

  test('fuses both rankings and returns each result once', async ({
    pilot: f,
    embeddings,
    assert,
  }) => {
    const { token } = await f.user()
    const summaries = ['Both speed and direction', record.summary, 'speed']
    await embeddings.seed(summaries)
    const search = async () => {
      const reply = await f.request(api + '/search?q=speed', token)
      reply.assertStatus(200)
      assert.notInclude(reply.text(), 'embedding')
      return reply.body().items.map((row: { summary: string }) => row.summary)
    }
    assert.sameMembers(await search(), [summaries[0], summaries[2]])
    assert.isEmpty(embeddings.requests)
    await embeddings.reconcile(f)
    const ranked = await search()
    assert.equal(ranked[0], summaries[0])
    assert.sameMembers(ranked, summaries)
  })

  test('type filters apply before the semantic limit with {sort} ordering')
    .with([{ sort: 'relevance' }, { sort: 'oldest' }, { sort: 'newest' }])
    .run(async ({ pilot: f, embeddings, assert }, { sort }) => {
      const { token } = await f.user()
      // Each excluded report is a closer semantic match than the eligible
      // semantic-only report. All 64 also match the keyword.
      await embeddings.seed(Array(64).fill('speed and velocity'))
      const publish = async (summary: string) => {
        const { data } = await f.grant(token, { complete: true })
        data.files['swarm.json'] = JSON.stringify({
          ...record,
          summary,
          types: ['simulation', 'algorithm'],
        })
        await f.publish(token, data)
        return data.tip
      }
      const semantic = await publish('Both directions')
      const keyword = await publish('speed')
      for (let batch = 0; batch < 3; batch++) await embeddings.reconcile(f)
      const suffix = sort === 'relevance' ? '' : '&sort=' + sort
      const response = await f.request(api + '/search?q=speed&type=algorithm' + suffix, token)
      response.assertStatus(200)
      assert.deepEqual(
        response.body().items.map((item: { oid: string }) => item.oid),
        sort === 'oldest' ? [semantic, keyword] : [keyword, semantic]
      )
    })

  test('filter-only browsing does not send an embedding request', async ({
    pilot: f,
    embeddings,
    assert,
  }) => {
    const { token } = await f.user()
    await embeddings.seed([record.summary])
    await embeddings.reconcile(f)
    const before = embeddings.requests.length
    const page = await f.request(api + '/search?type=analysis', token)
    page.assertStatus(200)
    assert.equal(page.body().items[0].summary, record.summary)
    assert.equal(embeddings.requests.length, before)
  })

  test('chronological pages merge overlapping keyword and semantic matches, {$self} first')
    .with(['oldest', 'newest'])
    .run(async ({ pilot: f, embeddings, assert }, sort) => {
      const { token } = await f.user()
      const matches = ['Both speed and direction', 'speed', 'velocity'].flatMap((text) =>
        [1, 2, 3].map((n) => text + ' ' + n)
      )
      // Give the batch one timestamp. The commit ID breaks ties in
      // both directions, including at the page boundary.
      await embeddings.seed([...matches, 'unrelated'])
      await db
        .from('contributions')
        .where('mission', 'tracklets')
        .update({ created_at: new Date(0) })
      await embeddings.reconcile(f)
      const url = api + '/search?q=speed&sort=' + sort
      const first = await f.request(url, token)
      first.assertStatus(200)
      assert.equal(first.body().next, 8)
      const last = await f.request(url + '&offset=' + first.body().next, token)
      last.assertStatus(200)
      assert.isNull(last.body().next)
      const reports = [...first.body().items, ...last.body().items]
      assert.deepEqual(
        reports.map((item) => item.summary),
        sort === 'oldest' ? matches.toReversed() : matches
      )
    })

  test('a chronological hybrid search can page past the first nine keyword matches', async ({
    pilot: f,
    embeddings,
    assert,
  }) => {
    const { token } = await f.user()
    const keywords = Array.from({ length: 14 }, (_, i) => 'speed ' + i)
    await embeddings.seed([...keywords, 'velocity'])
    await db
      .from('contributions')
      .where('mission', 'tracklets')
      .update({ created_at: new Date(0) })
    await embeddings.reconcile(f)
    const page = await f.request(api + '/search?q=speed&sort=newest&offset=8', token)
    page.assertStatus(200)
    assert.deepEqual(
      page.body().items.map((item: { summary: string }) => item.summary),
      [...keywords.slice(8), 'velocity']
    )
    assert.isNull(page.body().next)
  })

  test('formats a titled publication for Gemini document retrieval', async ({
    pilot: f,
    embeddings,
    assert,
  }) => {
    const { token } = await f.user()
    const { data } = await f.grant(token)
    data.files['swarm.json'] = JSON.stringify({
      ...record,
      title: 'Orbital motion',
      tags: ['orbit', 'speed'],
    })
    await f.publish(token, data)
    assert.equal(await embeddings.reconcile(f), 1)
    assert.deepEqual(embeddings.requests, [
      ['title: Orbital motion | text: toy-01\n' + record.summary + '\norbit speed'],
    ])
  })

  test('a semantic match in another mission cannot promote the same OID here', async ({
    pilot: f,
    embeddings,
    assert,
  }) => {
    const { token } = await f.user()
    await embeddings.seed(['unrelated'])
    await embeddings.seed([record.summary], 'mosaic')
    await embeddings.reconcile(f)
    const other = await f.request('/api/v1/missions/mosaic/search?q=speed', token)
    other.assertStatus(200)
    assert.equal(other.body().items[0].oid, '0'.repeat(40))
    const reply = await f.request(api + '/search?q=speed', token)
    reply.assertStatus(200)
    assert.isEmpty(reply.body().items)
  })

  test('caps semantic expansion and keeps the full keyword tail across pages', async ({
    pilot: f,
    embeddings,
    assert,
  }) => {
    const { token } = await f.user()
    const keywords = Array.from({ length: 67 }, (_, i) => 'speed ' + i)
    await embeddings.seed([...keywords, ...Array(66).fill(record.summary)])
    for (let batch = 0; batch < 5; batch++) await embeddings.reconcile(f)
    const results: string[] = []
    const oids = new Set<string>()
    let cursor = 0
    for (let page = 0; page < 18; page++) {
      const reply = await f.request(api + '/search?q=speed&offset=' + cursor, token)
      reply.assertStatus(200)
      const { items, next } = reply.body()
      for (const item of items) {
        results.push(item.summary)
        oids.add(item.oid)
      }
      if (next === null) break
      cursor = next
    }
    assert.equal(oids.size, 131)
    assert.sameMembers(results, [...keywords, ...Array(64).fill(record.summary)])
  })

  test('each reconciliation claims at most 32 new records per mission', async ({
    pilot: f,
    embeddings,
    assert,
  }) => {
    await embeddings.seed(Array(33).fill(record.summary))
    assert.equal(await embeddings.reconcile(f), 32)
    assert.equal(await embeddings.reconcile(f), 1)
    assert.equal(await embeddings.reconcile(f), 0)
    assert.lengthOf(embeddings.requests, 2)
  })

  test('a hide and restore invalidates the response in flight', async ({
    pilot: f,
    embeddings,
    assert,
  }) => {
    const { token } = await f.user()
    const moderator = await f.user('moderator', true)
    const { data } = await f.grant(token)
    await f.publish(token, data)
    const moderate = (action: string) =>
      f.request(api + '/moderations', moderator.token, {
        action,
        oid: data.tip,
        reason: 'Review evidence',
      })
    let hidden
    embeddings.during = async () => {
      const restricted = await moderate('restrict')
      restricted.assertStatus(200)
      hidden = await db.from('contribution_embeddings').where('oid', data.tip).first()
      const restored = await moderate('restore')
      restored.assertStatus(200)
    }
    assert.equal(await embeddings.reconcile(f), 0)
    assert.isNull(hidden)
    embeddings.during = undefined
    assert.equal(await embeddings.reconcile(f), 1)
    const restricted = await moderate('restrict')
    restricted.assertStatus(200)
    const response = await f.request(api + '/search?q=speed', token)
    response.assertStatus(200)
    assert.isEmpty(response.body().items)
    assert.lengthOf(embeddings.requests, 2)
  })

  test('only a change in indexed fields queues a replayed record again', async ({
    pilot: f,
    embeddings,
    assert,
  }) => {
    const { token } = await f.user()
    const parent = await f.grant(token, { complete: true })
    await f.publish(token, parent.data)
    const { data } = await f.grant(token, { attempt: await f.attempt(token, parent.data.tip) })
    await f.publish(token, data)
    assert.equal(await embeddings.reconcile(f), 2)
    const restore = async () => {
      const repair = await ace.create(SwarmRestore, ['tracklets', '--apply'])
      await repair.exec()
      repair.assertSucceeded()
    }
    const edge = () => db.from('edges').where('dependent', data.tip).where('relation', 'base')
    await edge().delete()
    await restore()
    assert.lengthOf(await edge(), 1)
    assert.equal(await embeddings.reconcile(f), 0)
    await db.from('contributions').where('oid', data.tip).update({ summary: 'Projection drift' })
    assert.equal(await embeddings.reconcile(f), 1)
    await restore()
    assert.equal(await embeddings.reconcile(f), 1)
    assert.include(embeddings.requests.at(-1)![0], record.summary)
  }).setup(() => {
    ace.ui.switchMode('raw')
    return () => ace.ui.switchMode('normal')
  })

  test('only an unexpired lease may store a response', async ({ pilot: f, embeddings, assert }) => {
    await embeddings.seed([record.summary])
    embeddings.during = async () => {
      await db.from('contribution_embeddings').update({ retry_at: new Date(0) })
    }
    assert.equal(await embeddings.reconcile(f), 0)
    embeddings.during = undefined
    assert.equal(await embeddings.reconcile(f), 1)
  })

  test('failed batches stay pending until retry')
    .with([...failures])
    .run(async ({ pilot: f, embeddings, assert }, failure) => {
      await embeddings.seed([record.summary, 'another'])
      embeddings.failure = failure
      assert.equal(await embeddings.reconcile(f), 0)
      assert.equal(await embeddings.reconcile(f), 0)
      assert.lengthOf(embeddings.requests, 1)
      embeddings.failure = undefined
      await db.from('contribution_embeddings').update({ retry_at: new Date(0) })
      assert.equal(await embeddings.reconcile(f), 2)
    })

  test('search falls back to keyword matches on provider errors')
    .with(failures.filter((failure) => failure !== 'extra'))
    .run(async ({ pilot: f, embeddings, assert }, failure) => {
      const { token } = await f.user()
      await embeddings.seed([record.summary, 'speed'])
      await embeddings.reconcile(f)
      embeddings.failure = failure
      const reply = await f.request(api + '/search?q=speed', token)
      reply.assertStatus(200)
      assert.deepEqual(
        reply.body().items.map((row: { summary: string }) => row.summary),
        ['speed']
      )
      assert.lengthOf(embeddings.requests, 2)
    })

  test('skips credential-like record text when indexing', async ({
    pilot: f,
    embeddings,
    assert,
  }) => {
    const { token } = await f.user()
    const { data } = await f.grant(token)
    data.files['swarm.json'] = JSON.stringify({
      ...record,
      summary: 'password=',
      tags: ['sampletag'],
    })
    await f.publish(token, data)
    await embeddings.seed([record.summary])
    assert.equal(await embeddings.reconcile(f), 1)
    assert.deepEqual(embeddings.requests, [
      ['title: none | text: toy-01\n' + record.summary + '\n'],
    ])
  })

  test('keeps credential-like search terms local')
    .with(['sk-' + 'a'.repeat(28), 'AQ.' + 'x'.repeat(50), 'AIza' + 'x'.repeat(35)])
    .run(async ({ pilot: f, embeddings, assert }, credential) => {
      const { token } = await f.user()
      await embeddings.seed([record.summary])
      assert.equal(await embeddings.reconcile(f), 1)
      const sensitive = await f.request(api + '/search?q=' + credential, token)
      sensitive.assertStatus(200)
      assert.lengthOf(embeddings.requests, 1)
    })
})

test('Gemini API key indexes separate records and retrieves a semantic match', async ({
  client,
  assert,
}) => {
  const pilot = new Pilot(client)
  const cleanup = await pilot.setup()
  const embeddings = new Embeddings()
  const restore = embeddings.install('gemini')
  try {
    const { token } = await pilot.user()
    await embeddings.seed(['Velocity prediction', 'Unrelated'])
    assert.equal(await embeddings.reconcile(pilot), 2)
    const result = await pilot.request(api + '/search?q=speed', token)
    result.assertStatus(200)
    assert.deepEqual(
      result.body().items.map((item: { summary: string }) => item.summary),
      ['Velocity prediction']
    )
  } finally {
    restore()
    await cleanup()
  }
})
