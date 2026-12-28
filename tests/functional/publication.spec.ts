import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import Pilot, { api, record } from '#tests/helpers/pilot'
import { connect, header } from '#tests/helpers/agent_connections'
import { randomUUID, createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'

test.group('Native publication control plane', (group) => {
  group.each.setup(async ({ context }) => {
    context.pilot = new Pilot(context.client)
    return context.pilot.setup()
  })

  test('a {peer} cannot {action} an admitted direct push')
    .with([
      { peer: 'sibling', action: 'read' },
      { peer: 'sibling', action: 'confirm' },
      { peer: 'second device', action: 'read' },
      { peer: 'second device', action: 'confirm' },
      { peer: 'second device', action: 'recover' },
    ])
    .run(async ({ pilot: f }, { peer, action }) => {
      const { owner, token } = await f.user()
      const { input, data, confirm } = await f.grant(token, { complete: true })
      const admitted = await f.admit(data)
      admitted.assertStatus(200)
      f.store(data)
      const path = api + '/pushes/' + data.push
      const { token: actor } = peer === 'sibling' ? { token } : await f.token(owner)
      const suffix = action === 'recover' ? '?attempt=' + input.attempt : ''
      const request =
        action === 'confirm' ? f.request(confirm, actor, {}) : f.request(path + suffix, actor)
      if (peer === 'sibling') request.header(header, await connect(f, token, 'south'))
      const denied = await request
      denied.assertStatus(404)
      denied.assertBodyContains({ error: 'unknown_push' })
      const pending = await f.request(path, token)
      pending.assertBodyContains({ state: 'admitted' })
      const published = await f.request(confirm, token, {})
      published.assertStatus(200)
      published.assertHeader('cache-control', 'private, no-store')
      published.assertBodyContains({ id: data.push, state: 'published', visible: true })
    })

  test('a second device cannot {action} a completed direct push')
    .with([
      { action: 'read the ordinary receipt', suffix: '', status: 404 },
      { action: 'confirm again', suffix: '/confirm', status: 404 },
      { action: 'recover a different attempt', suffix: '?attempt=' + randomUUID(), status: 404 },
      { action: 'provide a malformed attempt', suffix: '?attempt=wrong', status: 422 },
    ])
    .run(async ({ pilot: f }, { suffix, status }) => {
      const { owner, token } = await f.user()
      const other = await f.token(owner)
      const { data } = await f.grant(token, { complete: true })
      await f.publish(token, data)
      const path = api + '/pushes/' + data.push + suffix
      const denied = await f.request(path, other.token, suffix === '/confirm' ? {} : undefined)
      denied.assertStatus(status)
    })

  test('knowing both IDs does not reveal a settled direct receipt to an unrelated account', async ({
    pilot: f,
  }) => {
    const { token } = await f.user()
    const peer = await f.user('peer')
    const { input, data } = await f.grant(token, { complete: true })
    await f.publish(token, data)
    const path = api + '/pushes/' + data.push + '?attempt=' + input.attempt
    const denied = await f.request(path, peer.token)
    denied.assertStatus(404)
    denied.assertBody({ error: 'unknown_push' })
  })

  test('recovery returns only an exact, settled and still visible direct receipt', async ({
    pilot: f,
  }) => {
    const { owner, token } = await f.user()
    const other = await f.token(owner)
    const { input, data } = await f.grant(token, { complete: true })
    await f.publish(token, data)
    const path = api + '/pushes/' + data.push + '?attempt=' + input.attempt
    const recovered = await f.request(path, other.token)
    recovered.assertStatus(200)
    recovered.assertBody({
      id: data.push,
      oid: data.tip,
      state: 'published',
      visible: true,
      completion: 'completed',
    })
    const moderator = await f.user('moderator', true)
    const restrictedByModerator = await f.request(api + '/moderations', moderator.token, {
      action: 'restrict',
      oid: data.tip,
      reason: 'Check the disclosure',
    })
    restrictedByModerator.assertStatus(200)
    const restricted = await f.request(path, other.token)
    restricted.assertStatus(404)
  })

  test('an open direct lease cannot be recovered as settled work', async ({ pilot: f }) => {
    const { owner, token } = await f.user()
    const { token: next } = await f.token(owner)
    const { input, data } = await f.grant(token)
    await f.publish(token, data)
    const response = await f.request(
      api + '/pushes/' + data.push + '?attempt=' + input.attempt,
      next
    )
    response.assertStatus(404)
  })

  test('a follow-up cannot publish its unchanged base as a new tip', async ({
    pilot: f,
    assert,
  }) => {
    const { token } = await f.user()
    const { data } = await f.grant(token, { complete: true })
    await f.publish(token, data)
    const { id, generation, base } = await f.attempt(token, data.tip)
    const denied = await f.request(api + '/pushes', token, {
      attempt: id,
      generation,
      key: randomUUID(),
      base,
      tip: data.tip,
    })
    denied.assertStatus(422)
    denied.assertBodyContains({ errors: [{ field: 'tip', rule: 'notSameAs' }] })
    assert.lengthOf(await db.from('publications'), 1)
  })

  test('a negative result is searchable and a peer can reuse it without changing their parent', async ({
    pilot: f,
    assert,
  }) => {
    const alice = await f.user('alice')
    const bob = await f.user('bob')
    const failure = await f.grant(alice.token)
    failure.data.files['swarm.json'] = JSON.stringify({
      ...record,
      types: ['failure'],
      score: 100000,
      summary: 'Frame 3 horizontal residual rules out detection x.',
    })
    failure.data.files['track.json'] = '{"ids":["a","b","c","x"]}'
    const result = await f.publish(alice.token, failure.data)
    assert.equal(result.verdict, 'failed')
    assert.equal(result.measured, 1)
    assert.lengthOf(await db.from('tracks'), 0)
    const search = await f.request(api + '/search?q=horizontal%20residual', bob.token)
    search.assertStatus(200)
    assert.equal(search.body().items[0].oid, failure.data.tip)
    const next = await f.grant(bob.token)
    next.data.files['swarm.json'] = JSON.stringify({
      ...record,
      links: [{ relation: 'builds_on', target: failure.data.tip, why: 'Try d instead of x.' }],
    })
    const published = await f.publish(bob.token, next.data)
    assert.equal(published.measured, 0)
    assert.equal(published.owner, bob.owner)
    const inspect = await f.request(api + '/contributions/' + next.data.tip, alice.token)
    inspect.assertStatus(200)
    inspect.assertBodyContains({
      parent: null,
      replicated: 0,
      links: [{ oid: failure.data.tip, relation: 'builds_on' }],
    })
    assert.lengthOf(await db.from('tracks'), 1)
    const board = await f.request(api + '/explore', alice.token)
    assert.equal(board.body().items[0].oid, next.data.tip)
    assert.isAtMost(Buffer.byteLength(JSON.stringify(board.body())), 12288)
    const changes = await f.request(api + '/changes?since=' + board.body().cursor, alice.token)
    assert.deepEqual(changes.body().events, [])
  })

  test('dispatch is bound to the enabled repository and validated snapshot', async ({
    pilot: f,
    assert,
  }) => {
    const { token } = await f.user()
    const { input, data } = await f.grant(token)
    for (const slug of ['constructor', 'unknown', '__proto__']) {
      const wrong = await f.request('/api/v1/missions/' + slug + '/pushes', token, input)
      wrong.assertStatus(404)
    }
    const forged = await f.request(api + '/pushes', token, { ...input, mission: 'mosaic' })
    forged.assertStatus(422)
    const cross = await f.admit({ ...data, repo: 'test/mosaic' })
    cross.assertStatus(422)
    const other = await f.grant(token, { slug: 'mosaic', tip: data.tip })
    const mosaic = await f.publish(token, other.data)
    assert.equal(mosaic.measured, 10)
    assert.lengthOf(await db.from('mosaics'), 1)
    assert.lengthOf(await db.from('tracks'), 0)
    const bad = await f.internal('/internal/git/admit', { ...data, mission: 'mosaic' })
    bad.assertStatus(422)
    const unauthorized = await f.request(api + '/pushes/' + other.data.push, token)
    unauthorized.assertStatus(404)
    const different = await f.request(api + '/contributions/' + other.data.tip, token)
    different.assertStatus(404)
    const own = await f.publish(token, data)
    assert.equal(own.measured, 0)
    assert.lengthOf(await db.from('tracks'), 1)
    await db.from('missions').where('slug', 'tracklets').update({ enabled: false })
    const disabled = await f.request(api + '/pushes', token, input)
    disabled.assertStatus(404)
    const refused = await f.admit(data)
    refused.assertStatus(404)
  })

  test('forged claims, unknown sources, duplicate links and invalid trees fail before admission', async ({
    pilot: f,
    assert,
  }) => {
    const { token } = await f.user()
    const source = await f.grant(token, { complete: true })
    await f.publish(token, source.data)
    const { data } = await f.grant(token)
    const ref = { relation: 'uses_data', target: source.data.tip, why: 'Recheck.' }
    const invalid = [
      { ...record, mission: 'mosaic' },
      { ...record, owner: 7 },
      { ...record, links: [ref, ref] },
      { ...record, links: [{ ...ref, target: 'c'.repeat(40) }] },
      { ...record, links: [{ ...ref, target: 'HEAD' }] },
      { ...record, types: ['verification'] },
      { ...record, links: [{ ...ref, relation: 'verifies' }] },
    ]
    for (const item of invalid) {
      const result = await f.admit({
        ...data,
        files: { ...data.files, 'swarm.json': JSON.stringify(item) },
      })
      result.assertStatus(422)
    }
    for (const files of [
      { ...data.files, 'track.json': '{"ids":[],"ids":["a","b","c","d"]}' },
      { ...data.files, 'track.json': '{"ids":["a","b","c","d"],"metric":1000}' },
      { ...data.files, '.gitmodules': 'test' },
    ]) {
      const result = await f.admit({ ...data, files })
      result.assertStatus(422)
    }
    const stale = await f.internal('/internal/git/admit', data, 90)
    stale.assertStatus(401)
    const unsigned = await f.client.post('/internal/git/admit').json(data)
    unsigned.assertStatus(401)
    const p = await db.from('publications').where({ id: data.push }).firstOrFail()
    assert.equal(p.state, 'requested')
  })

  test('authorization retries are fingerprinted and an unused ticket cannot reserve a tip', async ({
    pilot: f,
    assert,
  }) => {
    const alice = await f.user('alice')
    const bob = await f.user('bob')
    const a = await f.grant(alice.token)
    const again = await f.request(api + '/pushes', alice.token, a.input)
    assert.equal(again.body().id, a.data.push)
    const changed = await f.request(api + '/pushes', alice.token, { ...a.input, complete: true })
    changed.assertStatus(409)
    const b = await f.grant(bob.token, { tip: a.data.tip })
    const [one, two] = await Promise.all([f.admit(a.data), f.admit(b.data)])
    assert.deepEqual([one.status(), two.status()].sort(), [200, 409])
    const winner = one.status() === 200 ? a : b
    const actor = winner === a ? alice : bob
    const receipt = await f.publish(actor.token, winner.data)
    assert.equal(receipt.owner, actor.owner)
    assert.lengthOf(await db.from('publications').where('state', 'published'), 1)
    const other = await f.request(winner.confirm, actor === alice ? bob.token : alice.token, {})
    other.assertStatus(404)
    const outsider = actor === alice ? bob : alice
    const foreign = await f.request(api + '/pushes/' + winner.data.push, outsider.token)
    foreign.assertStatus(404)
    const loser = await f.request((winner === a ? b : a).confirm, outsider.token, {})
    loser.assertStatus(409)
    loser.assertBodyContains({ state: 'unattributed' })
  })

  test('an alternate grant recovers the same request but cannot complete a different attempt', async ({
    pilot: f,
    assert,
  }) => {
    const { token } = await f.user()
    const old = await f.grant(token, { complete: true })
    const current = await f.grant(token, { tip: old.data.tip, complete: true })
    const retry = await f.request(api + '/pushes', token, { ...current.input, key: randomUUID() })
    retry.assertStatus(200)
    const released = await f.request(api + '/attempts/' + old.input.attempt + '/release', token, {
      generation: old.input.generation,
    })
    released.assertStatus(200)
    const admitted = await f.admit(current.data)
    admitted.assertStatus(200)
    f.store(current.data)
    const alternate = api + '/pushes/' + retry.body().id + '/confirm'
    const same = await f.request(alternate, token, {})
    same.assertStatus(200)
    same.assertBodyContains({ state: 'published', id: current.data.push })
    const original = await f.request(current.confirm, token, {})
    const replay = await f.request(alternate, token, {})
    assert.deepEqual(original.body(), same.body())
    assert.deepEqual(replay.body(), same.body())
    const stale = await f.request(old.confirm, token, {})
    stale.assertStatus(409)
    stale.assertBodyContains({ state: 'unattributed' })
    const first = await db.from('attempts').where('id', old.input.attempt).firstOrFail()
    assert.equal(first.outcome, 'released')
  })

  test('a rolled-back mission hook leaves no credit and concurrent confirmation retries commit once', async ({
    pilot: f,
    assert,
  }) => {
    const { token } = await f.user()
    const { data, confirm, input } = await f.grant(token, { complete: true })
    const admission = await f.admit(data)
    admission.assertStatus(200)
    f.store(data)
    // Inject a database failure at the mission projection, after shared writes.
    await db.rawQuery('ALTER TABLE tracks ADD CONSTRAINT test_failure CHECK (false) NOT VALID')
    try {
      const failed = await f.request(confirm, token, {})
      failed.assertStatus(500)
      failed.assertBody({ message: 'Internal server error' })
    } finally {
      await db.rawQuery('ALTER TABLE tracks DROP CONSTRAINT test_failure')
    }
    assert.lengthOf(await db.from('evaluations'), 0)
    assert.lengthOf(await db.from('edges'), 0)
    assert.lengthOf(await db.from('contributions').where('oid', data.tip), 0)
    assert.lengthOf(await db.from('mission_events').whereIn('type', ['published', 'completed']), 0)
    const confirmations = await Promise.all(
      Array.from({ length: 6 }, () => f.request(confirm, token, {}))
    )
    for (const response of confirmations) {
      response.assertStatus(200)
      assert.deepEqual(response.body(), confirmations[0].body())
    }
    assert.lengthOf(await db.from('evaluations'), 1)
    assert.lengthOf(await db.from('tracks'), 1)
    for (const type of ['completed', 'published']) {
      assert.lengthOf(await db.from('mission_events').where({ type }), 1)
    }
    const more = await f.request(api + '/pushes', token, {
      key: randomUUID(),
      attempt: input.attempt,
      base: data.tip,
      generation: input.generation,
      tip: 'f'.repeat(40),
    })
    more.assertStatus(409)
  })

  test('a published {slug} hypothesis has no measurement')
    .with([{ slug: 'tracklets' }, { slug: 'mosaic' }])
    .run(async ({ pilot: f, assert }, { slug }) => {
      const { token } = await f.user()
      const { data } = await f.grant(token, { slug })
      data.files['swarm.json'] = JSON.stringify({
        ...JSON.parse(data.files['swarm.json']),
        types: ['hypothesis'],
        metadata: { difference: 'Use alternative inputs', test: 'Compare checker output' },
        score: 9000,
      })
      const receipt = await f.publish(token, data)
      assert.equal(receipt.verdict, 'unscored')
      assert.isNull(receipt.measured)
      const detail = await f.request(`/api/v1/missions/${slug}/contributions/${data.tip}`, token)
      detail.assertStatus(200)
      detail.assertBodyContains({ outcome: 'unscored', measured: null })
    })

  test('a published {slug} {kind} identifies the complete checker source')
    .with(
      ['tracklets', 'mosaic'].flatMap((slug) =>
        ['analysis', 'hypothesis'].map((kind) => ({ slug, kind }))
      )
    )
    .run(async ({ pilot: f }, { slug, kind }) => {
      const { token } = await f.user()
      const { data } = await f.grant(token, { slug })
      data.files['swarm.json'] = JSON.stringify({
        ...JSON.parse(data.files['swarm.json']),
        metadata: { difference: 'Use alternative inputs', test: 'Compare checker output' },
        types: [kind],
      })
      await f.publish(token, data)
      const bytes = await readFile(new URL(`../../missions/${slug}/checker.ts`, import.meta.url))
      const checker = createHash('sha256').update(bytes).digest('hex')
      const detail = await f.request(`/api/v1/missions/${slug}/contributions/${data.tip}`, token)
      detail.assertStatus(200)
      detail.assertBodyContains({ checker })
    })

  test('Mosaic admission rejects {reason}')
    .with([
      { reason: 'a foreign scope', scope: record.scope, extra: {} },
      { reason: 'extra grid fields', scope: 'diamond', extra: { score: 10 } },
    ])
    .run(async ({ pilot: f, assert }, { scope, extra }) => {
      const { token } = await f.user()
      const { data } = await f.grant(token, { slug: 'mosaic' })
      data.files['swarm.json'] = JSON.stringify({ ...record, scope })
      data.files['grid.json'] = JSON.stringify({ ...JSON.parse(data.files['grid.json']), ...extra })
      const denied = await f.admit(data)
      denied.assertStatus(422)
      denied.assertBodyContains({ error: 'invalid_grid' })
      const row = await db.from('publications').where({ id: data.push }).firstOrFail()
      assert.equal(row.state, 'requested')
      assert.isNull(row.submission)
    })
})
