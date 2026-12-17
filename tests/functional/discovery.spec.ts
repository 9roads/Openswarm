import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import Pilot, { api, record, seed } from '#tests/helpers/pilot'

test.group('Discovery and changes', (group) => {
  group.each.setup(async ({ context }) => {
    context.pilot = new Pilot(context.client)
    return context.pilot.setup()
  })

  test('{resource} continues across byte and count boundaries')
    .with(['explore', 'search', 'backlinks', 'sources'])
    .run(async ({ pilot: f, assert }, resource) => {
      const { token } = await f.user()
      const oids: string[] = []
      for (let i = 0; i < 17; i++) {
        const { data } = await f.grant(token, { complete: true })
        const links =
          i === 16
            ? oids.map((target) => ({ target, why: '文'.repeat(160), relation: 'builds_on' }))
            : []
        data.files['swarm.json'] = JSON.stringify({
          ...record,
          summary: 'Velocity ' + i + ' ' + '文'.repeat(460),
          links,
        })
        await f.publish(token, data)
        oids.push(data.tip)
      }
      const read = async (path: string) => {
        const reply = await f.request(api + path, token)
        reply.assertStatus(200)
        assert.isAtMost(Buffer.byteLength(JSON.stringify(reply.body())), 12 * 1024)
        return reply.body()
      }
      const collect = async (
        path: string,
        key: 'items' | 'backlinks' | 'links',
        cursor = 'next'
      ) => {
        let offset = 0
        const found: string[] = []
        for (let i = 0; i < 18; i++) {
          const page = await read(
            path +
              (path.includes('?') ? '&' : '?') +
              (key === 'links' ? 'links=' : 'offset=') +
              offset
          )
          if (key !== 'links') assert.isAtMost(page[key].length, 8)
          found.push(...page[key].map((row: { oid: string }) => row.oid))
          if (page[cursor] === null) return { found, pages: i + 1 }
          assert.isAbove(page[cursor], offset)
          offset = page[cursor]
        }
        throw new Error('Continuation did not terminate')
      }
      const sources = resource === 'sources'
      const result = await (resource === 'explore'
        ? collect('/explore', 'items')
        : resource === 'search'
          ? collect('/search?q=velocity', 'items')
          : sources
            ? collect('/contributions/' + oids[16], 'links', 'nextLinks')
            : collect('/contributions/' + seed, 'backlinks'))
      assert.isAtLeast(result.pages, sources ? 2 : 3)
      assert.sameMembers(result.found, sources ? oids.slice(0, 16) : oids)
    })

  test('the feed advances past restricted rows and keeps separate mission cursors', async ({
    pilot: f,
    assert,
  }) => {
    const { token } = await f.user()
    const { data } = await f.grant(token)
    await f.publish(token, data)
    const before = await f.request(api + '/changes?since=0', token)
    before.assertStatus(200)
    const event = before.body().events.find((e: { type: string }) => e.type === 'published')
    assert.equal(event.entity, data.tip)
    assert.equal(event.data.outcome, 'passed')
    const m = await f.mission()
    await db.transaction(async (trx) => {
      await m.lock(trx)
      await trx
        .from('contributions')
        .where({ mission: m.slug, oid: data.tip })
        .update({ visible: false })
      await m.emitMany(
        trx,
        Array.from({ length: 32 }, () => ({ type: 'disputed', entity: data.tip }))
      )
      await m.emit(trx, 'policy_changed', 'public-change')
    })
    const page = await f.request(api + '/changes?since=' + before.body().cursor, token)
    assert.isTrue(page.body().more)
    assert.isEmpty(page.body().events)
    assert.equal(Number(page.body().cursor), Number(before.body().cursor) + 32)
    const next = await f.request(api + '/changes?since=' + page.body().cursor, token)
    assert.isFalse(next.body().more)
    assert.lengthOf(next.body().events, 1)
    assert.equal(next.body().events[0].entity, 'public-change')
    const publicPage = await f.client.get('/m/tracklets/changes')
    publicPage.assertBody({ cursor: next.body().cursor })
    const separate = await f.request('/api/v1/missions/mosaic/changes', token)
    separate.assertBody({ events: [], more: false, cursor: '0' })
  })

  test('a restricted source between admission and confirmation withholds public credit', async ({
    pilot: f,
    assert,
  }) => {
    const author = await f.user()
    const peer = await f.user('peer')
    const mod = await f.user('moderator', true)
    const source = await f.grant(author.token)
    await f.publish(author.token, source.data)
    const next = await f.grant(peer.token, { complete: true })
    next.data.files['swarm.json'] = JSON.stringify({
      ...record,
      links: [{ relation: 'builds_on', target: source.data.tip, why: 'Try a new sequence' }],
    })
    const admission = await f.admit(next.data)
    admission.assertStatus(200)
    f.store(next.data)
    const restricted = await f.request(api + '/moderations', mod.token, {
      action: 'restrict',
      oid: source.data.tip,
      reason: 'Remove from public listings',
    })
    restricted.assertStatus(200)
    const final = await f.request(next.confirm, peer.token, {})
    final.assertBodyContains({ state: 'published', visible: false, completion: 'restricted' })
    const inspect = await f.request(api + '/contributions/' + next.data.tip, author.token)
    inspect.assertStatus(404)
    const feed = await f.request(api + '/changes', author.token)
    assert.notInclude(JSON.stringify(feed.body()), next.data.tip)
    assert.isEmpty(await db.from('mission_events').where('type', 'completed'))
  })

  test('explore reserves the leader for independent reuse, then inactive thin work and an unresolved failure', async ({
    pilot: f,
    assert,
  }) => {
    const author = await f.user('author')
    const peer = await f.user('peer')
    const another = await f.user('another')
    const hidden = await f.user('hidden')
    const contested = await f.user('contested')
    const mod = await f.user('moderator', true)
    const publish = async (token: string, kind = 'hypothesis', target?: string, tag = 'common') => {
      const { data } = await f.grant(token, { complete: true })
      data.files['swarm.json'] = JSON.stringify({
        ...record,
        kind,
        tags: [tag],
        links: target ? [{ relation: 'builds_on', target, why: 'Reuse this result' }] : [],
      })
      if (kind === 'failure') data.files['track.json'] = '{"ids":["a","b","c","x"]}'
      await f.publish(token, data)
      return data.tip
    }
    const leader = await publish(author.token, 'result')
    const frequent = await publish(author.token, 'result')
    await publish(peer.token, 'hypothesis', leader)
    await publish(another.token, 'hypothesis', leader)
    await publish(author.token, 'hypothesis', frequent)
    for (let i = 0; i < 3; i++) await publish(peer.token, 'hypothesis', frequent)
    const privateUse = await publish(hidden.token, 'hypothesis', frequent)
    const restricted = await f.request(api + '/moderations', mod.token, {
      action: 'restrict',
      oid: privateUse,
      reason: 'Exclude private evidence',
    })
    restricted.assertStatus(200)
    const wrongUse = await publish(contested.token, 'hypothesis', frequent)
    const correction = await f.grant(author.token, { complete: true })
    correction.data.files['swarm.json'] = JSON.stringify({
      ...record,
      kind: 'dispute',
      tags: ['common'],
      links: [{ relation: 'refutes', target: wrongUse, why: 'Wrong method' }],
    })
    await f.publish(author.token, correction.data)
    const thin = await publish(peer.token, 'hypothesis', undefined, 'sparse')
    const busy = await publish(peer.token, 'hypothesis', undefined, 'in-use')
    await f.attempt(another.token, busy)
    const failed = await publish(author.token, 'failure')
    const list = await f.request(api + '/explore', peer.token)
    list.assertStatus(200)
    const result = list.body()
    assert.deepEqual(
      result.items.slice(0, 3).map((item: { oid: string }) => item.oid),
      [leader, thin, failed]
    )
    assert.include(['field-01', 'field-02', 'field-03'], result.untouched)
  })
})
