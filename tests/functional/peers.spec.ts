import { randomUUID } from 'node:crypto'
import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import Pilot, { api, record } from '#tests/helpers/pilot'

test.group('Peer handoffs', (group) => {
  group.each.setup(async ({ context }) => {
    context.pilot = new Pilot(context.client)
    return context.pilot.setup()
  })

  test('workers can reach all active attempts beyond the board preview', async ({
    pilot: f,
    assert,
  }) => {
    const owners = await Promise.all(Array.from({ length: 12 }, (_, i) => f.user('peer-' + i)))
    const ids = []
    for (const owner of owners) {
      const attempt = await f.attempt(owner.token)
      ids.push(attempt.id)
    }
    const { token } = owners[0]
    const board = await f.request(api + '/explore', token)
    board.assertStatus(200)
    assert.lengthOf(board.body().active, 4)
    const path = 'attempts'
    const seen = []
    let offset: number | null = 0
    do {
      const response = await f.request(api + '/' + path + '?offset=' + offset, token)
      response.assertStatus(200)
      const { items, next } = response.body()
      assert.isAtMost(items.length, 8)
      assert.isAtMost(Buffer.byteLength(JSON.stringify(response.body())), 12288)
      seen.push(...items.map((item: { id: string }) => item.id))
      if (next !== null) assert.isAbove(next, offset)
      offset = next
    } while (offset !== null)
    assert.sameMembers(seen, ids)
    const other = await f.request('/api/v1/missions/mosaic/' + path, token)
    other.assertBody({ items: [], next: null })
  })

  test('fresh work suggests only peers in the default scope when no scope is supplied', async ({
    pilot: f,
    assert,
  }) => {
    const start = async (name: string, scope?: string) => {
      const { token } = await f.user(name)
      const response = await f.request(api + '/attempts', token, {
        base: null,
        scope,
        key: randomUUID(),
        intent: 'Check the observations',
      })
      response.assertStatus(200)
      return response.body()
    }
    await start('other', 'field-01')
    const peer = await start('peer', 'toy-01')
    const fresh = await start('investigator')
    assert.include(fresh, { scope: 'toy-01', base: null, disputed: false, needsReview: false })
    assert.deepEqual(fresh.notices, [])
    assert.lengthOf(fresh.similar, 1)
    assert.equal(fresh.similar[0].id, peer.id)
  })

  test('same-scope peers on different tips can redirect and release with a reason', async ({
    pilot: f,
    assert,
  }) => {
    const first = await f.user('first')
    const second = await f.user('second')
    const trial = await f.grant(first.token)
    await f.publish(first.token, trial.data)
    const progress = 'Testing the final observation'
    const update = await f.request(
      api + '/attempts/' + trial.input.attempt + '/progress',
      first.token,
      { generation: 1, progress }
    )
    update.assertStatus(200)
    const start = await f.request(api + '/attempts', second.token, {
      base: null,
      scope: record.scope,
      key: randomUUID(),
      intent: 'Check the same input',
    })
    start.assertStatus(200)
    assert.equal(start.body().similar[0].tip, trial.data.tip)
    assert.equal(start.body().similar[0].progress, progress)
    const active = await f.request(api + '/attempts', first.token)
    assert.include(active.body().items[0], {
      activity: 'develop',
      hypothesis: null,
      scope: record.scope,
      base: null,
      tip: null,
      owner: 'second',
    })
    const { id, generation } = start.body()
    const reason = 'Switching to a different input'
    const release = await f.request(api + '/attempts/' + id + '/release', second.token, {
      generation,
      reason,
    })
    release.assertStatus(200)
    const feed = await f.request(api + '/changes', first.token)
    const events = feed.body().events
    assert.equal(events.at(-1).data.reason, reason)
    assert.equal(
      events.find((e: { type: string }) => e.type === 'progress').latest.progress,
      progress
    )
  })

  test('progress checks scope, credential safety, device and lease generation', async ({
    pilot: f,
  }) => {
    const { owner, token } = await f.user()
    const peer = await f.token(owner)
    const input = { base: null, key: randomUUID(), intent: 'Explore', scope: 'field-01' }
    const invalid = await f.request(api + '/attempts', token, { ...input, scope: 'unknown' })
    invalid.assertStatus(422)
    const opened = await f.request(api + '/attempts', token, input)
    opened.assertBodyContains({ scope: input.scope })
    const clash = await f.request(api + '/attempts', token, { ...input, scope: 'field-02' })
    clash.assertStatus(409)
    const { id, generation } = opened.body()
    const path = api + '/attempts/' + id + '/progress'
    const update = { generation, progress: 'Comparing detections' }
    const invalidText = await f.request(path, token, { generation, progress: 'password=12345678' })
    invalidText.assertStatus(422)
    const wrong = await f.request(path, peer.token, update)
    wrong.assertStatus(409)
    const stale = await f.request(path, token, { ...update, generation: generation + 1 })
    stale.assertStatus(409)
    await db
      .from('attempts')
      .where({ mission: 'tracklets', id })
      .update({ expires_at: new Date(0) })
    const late = await f.request(path, token, update)
    late.assertStatus(409)
  })

  test('a restricted base hides progress and historical event text', async ({
    pilot: f,
    assert,
  }) => {
    const { token } = await f.user()
    const mod = await f.user('moderator', true)
    const input = await f.grant(token, { complete: true })
    await f.publish(token, input.data)
    const start = await f.request(api + '/attempts', token, {
      base: input.data.tip,
      key: randomUUID(),
      intent: 'Restricted experiment',
    })
    const { id, generation } = start.body()
    const updated = await f.request(api + '/attempts/' + id + '/progress', token, {
      generation,
      progress: 'Restricted update',
    })
    updated.assertStatus(200)
    const hidden = await f.request(api + '/moderations', mod.token, {
      action: 'restrict',
      oid: input.data.tip,
      reason: 'Hide this input',
    })
    hidden.assertStatus(200)
    for (const resource of ['attempts', 'changes', 'explore']) {
      const response = await f.request(api + '/' + resource, token)
      response.assertStatus(200)
      const body = JSON.stringify(response.body())
      for (const value of [id, input.data.tip, 'Restricted']) assert.notInclude(body, value)
    }
    const next = await f.request(api + '/attempts', token, {
      key: randomUUID(),
      base: null,
      intent: 'Public study',
    })
    next.assertBodyContains({ similar: [] })
  })

  test('preflight finds a contested input on another branch without crossing missions', async ({
    pilot: f,
    assert,
  }) => {
    const { token } = await f.user()
    const { data } = await f.grant(token, { complete: true })
    await f.publish(token, data)
    const challenge = await f.grant(token, { complete: true })
    challenge.data.files['swarm.json'] = JSON.stringify({
      ...record,
      types: ['dispute'],
      links: [{ target: data.tip, relation: 'refutes', why: 'Look at the missing frame' }],
    })
    await f.publish(token, challenge.data)
    const suffix = '/reviews?sources[]=' + challenge.data.tip + '&sources[]=' + data.tip
    const response = await f.request(api + suffix, token)
    response.assertStatus(200)
    assert.lengthOf(response.body().items, 1)
    assert.equal(response.body().items[0].oid, data.tip)
    assert.deepEqual(response.body().items[0].notices, [challenge.data.tip])
    const foreign = await f.request('/api/v1/missions/mosaic' + suffix, token)
    foreign.assertBody({ items: [] })
    const tooMany = await f.request(
      api +
        '/reviews?' +
        Array.from({ length: 18 }, (_, i) => 'sources[]=' + i.toString(16).padStart(40, '0')).join(
          '&'
        ),
      token
    )
    tooMany.assertStatus(422)
  })
})
