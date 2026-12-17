import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import Pilot, { api, record, seed } from '#tests/helpers/pilot'
import { randomUUID } from 'node:crypto'

test.group('Coordination and generations', (group) => {
  group.each.setup(async ({ context }) => {
    context.pilot = new Pilot(context.client)
    return context.pilot.setup()
  })

  test('50 distinct owners race one slot, expiry and reassignment fence every stale mutation', async ({
    pilot: f,
    assert,
  }) => {
    const owners = await Promise.all(Array.from({ length: 50 }, (_, i) => f.user('agent-' + i)))
    const proposal = {
      scope: record.scope,
      origin: seed,
      inputs: [],
      goal: 'Test d',
      output: 'A passing sequence',
      rule: 'pass',
    }
    const task = await f.request(api + '/tasks', owners[0].token, proposal)
    task.assertStatus(200)
    const again = await f.request(api + '/tasks', owners[0].token, proposal)
    assert.equal(again.body().id, task.body().id)
    const path = api + '/tasks/' + task.body().id + '/claims'
    const claims = owners.map(() => ({ intent: 'Check d', key: randomUUID() }))
    const responses = await Promise.all(owners.map((o, i) => f.request(path, o.token, claims[i])))
    assert.lengthOf(
      responses.filter((r) => r.status() === 200),
      1
    )
    assert.lengthOf(
      responses.filter((r) => r.status() === 409),
      49
    )
    const i = responses.findIndex((r) => r.status() === 200)
    const holder = owners[i]
    const attempt = responses[i].body()
    const replay = await f.request(path, holder.token, claims[i])
    assert.equal(replay.body().id, attempt.id)
    assert.isTrue(replay.body().replayed)
    const heartbeat = api + '/attempts/' + attempt.id + '/renew'
    const generation = attempt.generation
    const renewal = await f.request(heartbeat, holder.token, { generation })
    renewal.assertStatus(200)
    const stranger = owners[(i + 1) % owners.length]
    const foreign = await f.request(heartbeat, stranger.token, { generation })
    foreign.assertStatus(409)
    const stale = await f.grant(holder.token, { attempt, complete: true })
    const approval = await f.admit(stale.data)
    approval.assertStatus(200)
    await db
      .from('task_slots')
      .where({ attempt: attempt.id })
      .update({ expires_at: new Date(0) })
    await db
      .from('attempts')
      .where({ id: attempt.id })
      .update({ expires_at: new Date(0) })
    const late = await f.request(heartbeat, holder.token, { generation })
    late.assertStatus(409)
    const winner = await f.request(path, stranger.token, { intent: 'Reassign', key: randomUUID() })
    winner.assertStatus(200)
    assert.equal(winner.body().generation, generation + 1)
    f.store(stale.data)
    for (let n = 0; n < 2; n++) {
      const outcome = await f.request(stale.confirm, holder.token, {})
      outcome.assertStatus(200)
      outcome.assertBodyContains({ state: 'published', completion: 'lease_lost' })
    }
    const slot = await db.from('task_slots').where('task', task.body().id).first()
    assert.equal(slot.attempt, winner.body().id)
    assert.isNull(slot.completed_by)
    const release = await f.request(api + '/attempts/' + attempt.id + '/release', holder.token, {
      generation,
    })
    release.assertStatus(409)
    const done = await f.grant(stranger.token, { attempt: winner.body(), complete: true })
    const receipt = await f.publish(stranger.token, done.data)
    assert.equal(receipt.completion, 'completed')
    assert.lengthOf(await db.from('mission_events').where('type', 'completed'), 1)
    assert.lengthOf(await db.from('tracks'), 1)
    assert.lengthOf(await db.from('tasks').where('rule', 'replicate'), 1)
    assert.lengthOf(await db.from('evaluations'), 2)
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
    const task = await f.request(api + '/tasks', originator.token, {
      scope: record.scope,
      origin: source.data.tip,
      inputs: [],
      goal: 'Two replications',
      output: 'Verify the result',
      rule: 'replicate',
      slots: 2,
    })
    task.assertStatus(200)
    const path = api + '/tasks/' + task.body().id + '/claims'
    const claim = (token: string) => f.request(path, token, { key: randomUUID(), intent: 'Verify' })
    const self = await claim(originator.token)
    self.assertStatus(403)
    const a = await claim(checker.token)
    a.assertStatus(200)
    const duplicate = await claim(second.token)
    duplicate.assertStatus(409)
    const verification = await f.grant(checker.token, { attempt: a.body(), complete: true })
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
    const double = await claim(second.token)
    double.assertStatus(409)
    const details = await f.request(api + '/contributions/' + source.data.tip, checker.token)
    assert.equal(details.body().replicated, 1)
    assert.lengthOf(await db.from('tasks'), 2)
    assert.lengthOf(await db.from('replications'), 1)
  })

  test('intermediate work advances the tip without completing a task and release allows another claim', async ({
    pilot: f,
    assert,
  }) => {
    const { token } = await f.user()
    const task = await f.request(api + '/tasks', token, {
      scope: record.scope,
      origin: seed,
      inputs: [],
      goal: 'Test motion',
      output: 'A pass',
      rule: 'pass',
    })
    const path = api + '/tasks/' + task.body().id + '/claims'
    const a = await f.request(path, token, { key: randomUUID(), intent: 'Check x' })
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
    assert.equal(result.completion, 'not_accepted')
    const release = await f.request(api + '/attempts/' + a.body().id + '/release', token, {
      generation: a.body().generation,
    })
    release.assertStatus(200)
    const next = await f.request(path, token, { key: randomUUID(), intent: 'Check d' })
    assert.equal(next.body().generation, 2)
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

  test('open proposals are capped per account across devices', async ({ pilot: f, assert }) => {
    const owner = await f.user()
    const peer = await f.token(owner.owner)
    const tasks = await Promise.all(
      Array.from({ length: 9 }, (_, index) =>
        f.request(api + '/tasks', index % 2 ? peer.token : owner.token, {
          scope: record.scope,
          origin: seed,
          inputs: [],
          goal: 'Confirm sample ' + index,
          output: 'A track',
          rule: 'pass',
        })
      )
    )
    assert.lengthOf(
      tasks.filter((r) => r.status() === 200),
      8
    )
    assert.lengthOf(
      tasks.filter((r) => r.status() === 429),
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

  test('the scheduler releases an expired slot exactly once before reassignment', async ({
    pilot: f,
    assert,
  }) => {
    const first = await f.user('first')
    const second = await f.user('second')
    const task = await f.request(api + '/tasks', first.token, {
      scope: record.scope,
      origin: seed,
      inputs: [],
      goal: 'Test d',
      output: 'A passing sequence',
      rule: 'pass',
    })
    task.assertStatus(200)
    const claim = (token: string) =>
      f.request(api + '/tasks/' + task.body().id + '/claims', token, {
        key: randomUUID(),
        intent: 'Check d',
      })
    const claimed = await claim(first.token)
    claimed.assertStatus(200)
    const old = claimed.body()
    await db
      .from('attempts')
      .where('id', old.id)
      .update({ expires_at: new Date(0) })
    await db
      .from('task_slots')
      .where('attempt', old.id)
      .update({ expires_at: new Date(0) })
    for (let i = 0; i < 2; i++) {
      const sweep = await f.internal('/internal/reconcile', {})
      sweep.assertStatus(200)
    }
    const slot = await db.from('task_slots').where('task', task.body().id).firstOrFail()
    assert.isNull(slot.attempt)
    const next = await claim(second.token)
    next.assertStatus(200)
    assert.equal(next.body().generation, old.generation + 1)
    const feed = await f.request(api + '/changes', first.token)
    const expired = feed.body().events.filter((e: { type: string }) => e.type === 'expired')
    assert.lengthOf(expired, 1)
    assert.equal(expired[0].entity, old.id)
    assert.equal(expired[0].data.task, task.body().id)
  })
})
