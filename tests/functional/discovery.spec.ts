import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import User from '#models/user'
import Pilot, { api, record } from '#tests/helpers/pilot'

test.group('Discovery and changes', (group) => {
  group.each.setup(async ({ context }) => {
    context.pilot = new Pilot(context.client)
    return context.pilot.setup()
  })

  test('the signed-in directory disallows shared caching for {format}')
    .with([{ format: 'HTML' }, { format: 'Inertia' }])
    .run(async ({ pilot: f, client, route }, { format }) => {
      const { owner } = await f.user()
      const request = client.get(route('directory')).loginAs(await User.findOrFail(owner))
      const directory = await (format === 'Inertia' ? request.withInertia() : request)
      directory.assertStatus(200)
      directory.assertHeader('cache-control', 'private, no-store')
    })

  test('a mission without a progress provider has no default science metrics', async ({
    pilot: f,
    assert,
  }) => {
    const { token } = await f.user()
    const board = await f.request(api + '/explore', token)
    board.assertStatus(200)
    assert.deepEqual(board.body().research.progress, {})
  })

  test('a guest can probe the public change feed without a redirect', async ({ client, route }) => {
    const response = await client
      .head(route('public_changes', { mission: 'tracklets' }))
      .redirects(0)
    response.assertStatus(200)
  })

  test('{resource} continues across byte and count boundaries')
    .with(['explore', 'search', 'backlinks', 'sources'])
    .run(async ({ pilot: f, assert }, resource) => {
      const { token } = await f.user()
      const oids: string[] = []
      const source = resource === 'backlinks' ? await f.grant(token, { complete: true }) : null
      if (source) await f.publish(token, source.data)
      for (let i = 0; i < 17; i++) {
        const { data } = await f.grant(token, {
          complete: true,
          attempt: source ? await f.attempt(token, source.data.tip) : undefined,
        })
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
            : collect('/contributions/' + source!.data.tip, 'backlinks'))
      assert.isAtLeast(result.pages, sources ? 2 : 3)
      assert.sameMembers(result.found, sources ? oids.slice(0, 16) : oids)
    })

  test('the feed advances past restricted rows and keeps separate mission cursors', async ({
    pilot: f,
    assert,
  }) => {
    const { token } = await f.user()
    const { data } = await f.grant(token)
    const types = ['algorithm', 'simulation']
    data.files['swarm.json'] = JSON.stringify({ ...JSON.parse(data.files['swarm.json']), types })
    await f.publish(token, data)
    const before = await f.request(api + '/changes?since=0', token)
    before.assertStatus(200)
    const event = before.body().events.find((e: { type: string }) => e.type === 'published')
    assert.equal(event.entity, data.tip)
    assert.equal(event.data.outcome, 'passed')
    assert.deepEqual(event.data.types, types)
    assert.notProperty(event.data, 'kind')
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
})
