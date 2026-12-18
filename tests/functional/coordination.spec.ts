import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import Pilot, { api, record, seed } from '#tests/helpers/pilot'
import { randomUUID } from 'node:crypto'

test.group('Coordination and generations', (group) => {
  group.each.setup(async ({ context }) => {
    context.pilot = new Pilot(context.client)
    return context.pilot.setup()
  })

  test('50 independent investigators can start on the same base', async ({ pilot: f, assert }) => {
    const owners = await Promise.all(Array.from({ length: 50 }, (_, i) => f.user('agent-' + i)))
    const attempts = await Promise.all(owners.map(({ token }) => f.attempt(token)))
    assert.equal(new Set(attempts.map((a) => a.id)).size, 50)
    assert.isTrue(attempts.every((a) => a.base === seed && a.activity === 'develop'))
    assert.isEmpty(await db.from('task_slots'))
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
      kind: 'verification',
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
    const self = await f.grant(originator.token, { complete: true })
    self.data.files['swarm.json'] = verification.data.files['swarm.json']
    const denied = await f.admit(self.data)
    denied.assertStatus(422)
    const details = await f.request(api + '/contributions/' + source.data.tip, checker.token)
    assert.equal(details.body().replicated, 1)
    assert.isEmpty(await db.from('tasks'))
  })

  test('intermediate work advances the tip and completion closes the attempt', async ({
    pilot: f,
    assert,
  }) => {
    const { token } = await f.user()
    const a = await f.request(api + '/attempts', token, {
      base: seed,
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
    const feed = await db.from('mission_events').where('mission', 'tracklets').orderBy('seq')
    assert.deepEqual(
      feed.map((row) => Number(row.seq)),
      feed.map((_, i) => i + 1)
    )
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

  test('concurrent attempts are capped per account across devices', async ({
    pilot: f,
    assert,
  }) => {
    const owner = await f.user()
    const peer = await f.token(owner.owner)
    const attempts = await Promise.all(
      Array.from({ length: 6 }, (_, index) =>
        f.request(api + '/attempts', index % 2 ? peer.token : owner.token, {
          key: randomUUID(),
          base: seed,
          intent: 'Check the catalog',
        })
      )
    )
    assert.lengthOf(
      attempts.filter((a) => a.status() === 200),
      5
    )
    assert.lengthOf(
      attempts.filter((a) => a.status() === 429),
      1
    )
  })

  test('the scheduler advertises abandoned work once and a replay cannot revive it', async ({
    pilot: f,
    assert,
  }) => {
    const { token } = await f.user()
    const input = { base: seed, key: randomUUID(), intent: 'Check the catalog' }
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
