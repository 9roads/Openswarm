import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import Pilot, { api, record } from '#tests/helpers/pilot'
import { randomUUID } from 'node:crypto'

test.group('Coordination and generations', (group) => {
  group.each.setup(async ({ context }) => {
    context.pilot = new Pilot(context.client)
    return context.pilot.setup()
  })

  test('50 investigators can start independent roots on an empty board', async ({
    pilot: f,
    assert,
  }) => {
    const owners = await Promise.all(Array.from({ length: 50 }, (_, i) => f.user('agent-' + i)))
    const attempts = await Promise.all(owners.map(({ token }) => f.attempt(token)))
    assert.equal(new Set(attempts.map((a) => a.id)).size, 50)
    assert.isTrue(attempts.every((a) => a.base === null && a.activity === 'develop'))
  })
  test('replication uses the original input and requires distinct owners across all tokens', async ({
    pilot: f,
    assert,
  }) => {
    const originator = await f.user('origin')
    const checker = await f.user('checker')
    const second = await f.token(checker.owner)
    const source = await f.grant(originator.token)
    await f.publish(originator.token, source.data)
    const verification = await f.grant(checker.token, {
      attempt: await f.attempt(checker.token, source.data.tip),
      complete: true,
    })
    verification.data.files['swarm.json'] = JSON.stringify({
      ...record,
      types: ['verification'],
      links: [{ target: source.data.tip, relation: 'verifies', why: 'Same pinned check' }],
    })
    const altered = await f.admit({
      ...verification.data,
      files: { ...verification.data.files, 'track.json': '{"ids":["a","b","c","x"]}' },
    })
    altered.assertStatus(422)
    const result = await f.publish(checker.token, verification.data)
    assert.equal(result.completion, 'completed')
    const duplicate = await f.grant(second.token, {
      attempt: await f.attempt(second.token, source.data.tip),
      complete: true,
    })
    duplicate.data.files['swarm.json'] = verification.data.files['swarm.json']
    await f.publish(second.token, duplicate.data)
    const self = await f.grant(originator.token, {
      attempt: await f.attempt(originator.token, source.data.tip),
      complete: true,
    })
    self.data.files['swarm.json'] = verification.data.files['swarm.json']
    const denied = await f.admit(self.data)
    denied.assertStatus(422)
    const details = await f.request(api + '/contributions/' + source.data.tip, checker.token)
    assert.equal(details.body().replicated, 1)
  })

  test('a fresh investigation cannot publish a verification even with an explicit peer link', async ({
    pilot: f,
  }) => {
    const author = await f.user()
    const peer = await f.user('peer')
    const original = await f.grant(author.token, { complete: true })
    await f.publish(author.token, original.data)
    const { data } = await f.grant(peer.token, { complete: true })
    data.files['swarm.json'] = JSON.stringify({
      ...record,
      types: ['verification'],
      links: [{ target: original.data.tip, relation: 'verifies', why: 'Same track.' }],
    })
    const denied = await f.admit(data)
    denied.assertStatus(422)
    denied.assertBodyContains({ error: 'verification_mismatch' })
  })

  test('matching inputs cannot verify a different commit than the parent', async ({ pilot: f }) => {
    const author = await f.user()
    const peer = await f.user('peer')
    const first = await f.grant(author.token, { complete: true })
    await f.publish(author.token, first.data)
    const second = await f.grant(author.token, { complete: true })
    await f.publish(author.token, second.data)
    const { data } = await f.grant(peer.token, {
      attempt: await f.attempt(peer.token, first.data.tip),
      complete: true,
    })
    data.files['swarm.json'] = JSON.stringify({
      ...record,
      types: ['verification'],
      links: [{ target: second.data.tip, relation: 'verifies', why: 'Identical track.' }],
    })
    const denied = await f.admit(data)
    denied.assertStatus(422)
    denied.assertBodyContains({ error: 'verification_mismatch' })
  })

  test('a second agent cannot start a same-account repeat when the mission requires another owner', async ({
    pilot: f,
  }) => {
    const author = await f.user()
    const sibling = await f.token(author.owner)
    const original = await f.grant(author.token, { complete: true })
    await f.publish(author.token, original.data)
    const denied = await f.request(api + '/attempts', sibling.token, {
      key: randomUUID(),
      base: original.data.tip,
      activity: 'verify',
      intent: 'Repeat the original track',
    })
    denied.assertStatus(422)
    denied.assertBodyContains({ error: 'verification_mismatch' })
  })

  test('verification requires a published base from the start', async ({ pilot: f }) => {
    const { token } = await f.user()
    const denied = await f.request(api + '/attempts', token, {
      key: randomUUID(),
      base: null,
      activity: 'verify',
      intent: 'Check the observations',
    })
    denied.assertStatus(422)
    denied.assertBodyContains({ errors: [{ field: 'base', rule: 'required' }] })
  })

  test('intermediate work advances the tip and completion closes the attempt', async ({
    pilot: f,
    assert,
  }) => {
    const { token } = await f.user()
    const a = await f.request(api + '/attempts', token, {
      base: null,
      key: randomUUID(),
      intent: 'Check x',
    })
    const first = await f.grant(token, { attempt: a.body() })
    first.data.files['track.json'] = '{"ids":["a","b","c","x"]}'
    const open = await f.publish(token, first.data)
    assert.equal(open.completion, 'open')
    const obsolete = await f.request(api + '/pushes', token, { ...first.input, key: randomUUID() })
    obsolete.assertStatus(409)
    const second = await f.grant(token, {
      attempt: { ...a.body(), base: first.data.tip },
      complete: true,
    })
    second.data.files['track.json'] = first.data.files['track.json']
    const result = await f.publish(token, second.data)
    assert.equal(result.completion, 'completed')
    const detail = await f.request(api + '/contributions/' + second.data.tip, token)
    detail.assertBodyContains({ parent: first.data.tip })
    const feed = await db.from('mission_events').where('mission', 'tracklets').orderBy('seq')
    assert.deepEqual(
      feed.map((row) => Number(row.seq)),
      feed.map((_, i) => i + 1)
    )
  })

  test('checking a guest lease returns the current generation without extending it', async ({
    pilot: f,
  }) => {
    const { token } = await f.user()
    const input = { base: null, key: randomUUID(), intent: 'Check the catalog' }
    const started = await f.request(api + '/attempts', token, input)
    started.assertStatus(200)
    const { id, generation, expiresAt } = started.body()
    const resumed = await f.request(api + '/attempts/' + id + '/resume', token, {})
    resumed.assertStatus(200)
    resumed.assertBodyContains({ id, generation, expiresAt, outcome: 'active' })
    const persisted = await f.request(api + '/attempts', token, input)
    persisted.assertStatus(200)
    persisted.assertBodyContains({ id, generation, expiresAt, outcome: 'active', replayed: true })
  })

  test('a replacement grant can check settlement without taking over a lease', async ({
    pilot: f,
  }) => {
    const { owner, token } = await f.user()
    const { id, generation, expiresAt } = await f.attempt(token)
    const path = api + '/attempts/' + id
    const replacement = await f.token(owner)
    const active = await f.request(path + '/settlement', replacement.token)
    active.assertStatus(200)
    active.assertHeader('cache-control', 'private, no-store')
    active.assertBody({ id, generation, settled: false })
    const resumed = await f.request(path + '/resume', token, {})
    resumed.assertBodyContains({ generation, expiresAt })
    const released = await f.request(path + '/release', token, { generation })
    released.assertStatus(200)
    const logout = await f.client.delete('/api/v1/tokens/current').bearerToken(token)
    logout.assertStatus(200)
    const settled = await f.request(path + '/settlement', replacement.token)
    settled.assertBody({ id, generation, settled: true })
  })

  test('settlement hides attempts outside the authenticated mission and owner', async ({
    pilot: f,
  }) => {
    const { token } = await f.user()
    const peer = await f.user('peer')
    const { id } = await f.attempt(token)
    const path = '/attempts/' + id + '/settlement'
    const guest = await f.client.get(api + path).header('accept', 'application/json')
    guest.assertStatus(401)
    const foreign = await f.request(api + path, peer.token)
    foreign.assertStatus(404)
    foreign.assertBody({ error: 'unknown_attempt' })
    const mismatch = await f.request('/api/v1/missions/mosaic' + path, token)
    mismatch.assertStatus(404)
    mismatch.assertBody(foreign.body())
    const unknown = await f.request(api + '/attempts/' + randomUUID() + '/settlement', token)
    unknown.assertStatus(404)
    unknown.assertBody(foreign.body())
    await db.from('missions').where('slug', 'tracklets').update({ enabled: false })
    const disabled = await f.request(api + path, token)
    disabled.assertStatus(404)
  })

  test('a completed attempt can verify only a visible published base in its mission', async ({
    pilot: f,
    assert,
  }) => {
    const { token } = await f.user()
    const moderator = await f.user('moderator', true)
    const { input, data } = await f.grant(token, { complete: true })
    await f.publish(token, data)
    const { attempt: id, generation, tip } = input
    const path = api + '/attempts/' + id + '/settlement?base='
    const published = await f.request(path + tip, token)
    published.assertBody({ id, generation, settled: true })
    const mosaic = await f.grant(token, { slug: 'mosaic' })
    const receipt = await f.publish(token, mosaic.data)
    assert.isTrue(receipt.visible)
    const other = await f.request(path + mosaic.data.tip, token)
    other.assertBody({ id, generation, settled: false })
    const missing = await f.request(path + 'f'.repeat(40), token)
    missing.assertBody({ id, generation, settled: false })
    const malformed = await f.request(path + tip.slice(0, 7), token)
    malformed.assertStatus(422)
    const restricted = await f.request(api + '/moderations', moderator.token, {
      action: 'restrict',
      oid: tip,
      reason: 'Check the disclosure',
    })
    restricted.assertStatus(200)
    const hidden = await f.request(path + tip, token)
    hidden.assertBody({ id, generation, settled: false })
  })

  test('settlement waits for a renewal that commits after the old lease expires', async ({
    pilot: f,
  }) => {
    const { token, owner } = await f.user()
    const { id, generation } = await f.attempt(token)
    const path = api + '/attempts/' + id
    await db
      .from('attempts')
      .where({ mission: 'tracklets', owner, id })
      .update({ expires_at: db.raw("clock_timestamp()+interval '1 second'") })

    // Hold the renewal after its lease update, before the event and lease commit.
    const barrier = await db.transaction()
    let renewal
    let check
    try {
      await barrier.rawQuery('LOCK TABLE mission_events IN EXCLUSIVE MODE')
      renewal = f.request(path + '/renew', token, { generation }).send()
      const deadline = Date.now() + 5000
      while (true) {
        const {
          rows: [state],
        } = await barrier.rawQuery(
          `SELECT EXISTS (
             SELECT 1 FROM pg_locks waiter
             WHERE NOT waiter.granted AND writer.pid=ANY(pg_blocking_pids(waiter.pid))
           ) AS waiting
           FROM pg_locks writer
           WHERE writer.relation='mission_events'::regclass AND NOT writer.granted
             AND pg_backend_pid()=ANY(pg_blocking_pids(writer.pid))
             AND EXISTS (SELECT 1 FROM attempts WHERE mission=? AND owner=? AND id=?
                         AND expires_at<=clock_timestamp())`,
          ['tracklets', owner, id]
        )
        if (check && state?.waiting) break
        if (state && !check) check = f.request(path + '/settlement', token).send()
        if (Date.now() > deadline) throw new Error('Settlement did not overlap lease renewal')
      }
    } finally {
      await barrier.rollback()
      await Promise.all([renewal, check])
    }
    const renewed = await renewal
    renewed.assertStatus(200)
    const settled = await check
    settled.assertStatus(200)
    settled.assertBody({ id, generation, settled: false })
  }).timeout(15000)

  test('a reinstated participant can settle the attempt ended by suspension', async ({
    pilot: f,
  }) => {
    const { token } = await f.user('participant')
    const moderator = await f.user('moderator', true)
    const { id, generation } = await f.attempt(token)
    const path = api + '/attempts/' + id + '/settlement'
    const input = { handle: 'participant', reason: 'Review disclosure risk' }
    const suspended = await f.request(api + '/moderations', moderator.token, {
      ...input,
      action: 'suspend',
    })
    suspended.assertStatus(200)
    const denied = await f.request(path, token)
    denied.assertStatus(403)
    const restored = await f.request(api + '/moderations', moderator.token, {
      ...input,
      action: 'reinstate',
    })
    restored.assertStatus(200)
    const settled = await f.request(path, token)
    settled.assertStatus(200)
    settled.assertBody({ id, generation, settled: true })
  })

  test('an expired attempt settles only after its unadmitted ticket also expires', async ({
    pilot: f,
  }) => {
    const { token } = await f.user()
    const { input, data } = await f.grant(token)
    const { attempt: id, generation } = input
    const path = api + '/attempts/' + id + '/settlement'
    await db
      .from('attempts')
      .where({ mission: 'tracklets', id })
      .update({ expires_at: new Date(0) })
    const current = await f.request(path, token)
    current.assertBody({ id, generation, settled: false })
    const denied = await f.admit(data)
    denied.assertStatus(409)
    await db
      .from('publications')
      .where({ mission: 'tracklets', id: data.push })
      .update({ expires_at: new Date(0) })
    const expired = await f.request(path, token)
    expired.assertBody({ id, generation, settled: true })
  })

  test('admission remains unresolved after release and ticket expiry until publication', async ({
    pilot: f,
  }) => {
    const { token } = await f.user()
    const { data, input, confirm } = await f.grant(token)
    const { attempt: id, generation } = input
    const path = api + '/attempts/' + id
    const approved = await f.admit(data)
    approved.assertStatus(200)
    const released = await f.request(path + '/release', token, { generation })
    released.assertStatus(200)
    await db
      .from('publications')
      .where({ mission: 'tracklets', id: data.push })
      .update({ expires_at: new Date(0) })
    const unresolved = await f.request(path + '/settlement', token)
    unresolved.assertBody({ id, generation, settled: false })
    f.store(data)
    const published = await f.request(confirm, token, {})
    published.assertStatus(200)
    const settled = await f.request(path + '/settlement', token)
    settled.assertBody({ id, generation, settled: true })
  })

  test('a live lease rejects the wrong generation and a second device under the same owner', async ({
    pilot: f,
  }) => {
    const first = await f.user()
    const second = await f.token(first.owner)
    const a = await f.attempt(first.token)
    const path = api + '/attempts/' + a.id
    const bad = await f.request(path + '/renew', first.token, { generation: a.generation + 1 })
    bad.assertStatus(409)
    const takeover = await f.request(path + '/resume', second.token, {})
    takeover.assertStatus(403)
    const release = await f.request(path + '/release', second.token, { generation: a.generation })
    release.assertStatus(409)
    const renew = await f.request(path + '/renew', first.token, { generation: a.generation })
    renew.assertBodyContains({ outcome: 'active' })
    const withdrawn = await f.request(path + '/release', first.token, { generation: a.generation })
    withdrawn.assertBodyContains({ outcome: 'released' })
  })

  test('the active investigation limit counts work in other missions on the account', async ({
    pilot: f,
  }) => {
    const { token } = await f.user()
    await Promise.all(
      Array.from({ length: 10 }, (_, index) =>
        f.attempt(token, null, index % 2 ? 'mosaic' : 'tracklets')
      )
    )
    const extra = await f.request(api + '/attempts', token, {
      key: randomUUID(),
      base: null,
      intent: 'Check an additional source',
    })
    extra.assertStatus(429)
    extra.assertBody({ error: 'active_limit' })
  })

  test('eleven agents racing for one account’s ten slots cannot exceed the shared cap', async ({
    pilot: f,
    assert,
  }) => {
    const owner = await f.user()
    const peers = await Promise.all(Array.from({ length: 10 }, () => f.token(owner.owner)))
    const attempts = await Promise.all(
      [owner, ...peers].map(({ token }) =>
        f.request(api + '/attempts', token, {
          key: randomUUID(),
          base: null,
          intent: 'Check the catalog',
        })
      )
    )
    assert.lengthOf(
      attempts.filter((a) => a.status() === 200),
      10
    )
    assert.lengthOf(
      attempts.filter((a) => a.status() === 429),
      1
    )
    attempts.find((a) => a.status() === 429)!.assertBodyContains({ error: 'active_limit' })
  })

  test('the scheduler advertises abandoned work once and a replay cannot revive it', async ({
    pilot: f,
    assert,
  }) => {
    const { token } = await f.user()
    const input = { base: null, key: randomUUID(), intent: 'Check the catalog' }
    const a = await f.request(api + '/attempts', token, input)
    await db
      .from('attempts')
      .where('id', a.body().id)
      .update({ expires_at: new Date(0) })
    const stale = await f.request(api + '/attempts', token, input)
    stale.assertBodyContains({ outcome: 'expired', replayed: true })
    const sweep = await f.internal('/internal/reconcile', {})
    sweep.assertStatus(200)
    const repeat = await f.internal('/internal/reconcile', {})
    repeat.assertStatus(200)
    const feed = await f.request(api + '/changes', token)
    assert.deepEqual(
      feed.body().events.map((e: { type: string }) => e.type),
      ['started', 'expired']
    )
    const renew = await f.request(api + '/attempts/' + a.body().id + '/renew', token, {
      generation: 1,
    })
    renew.assertStatus(409)
  })
})
