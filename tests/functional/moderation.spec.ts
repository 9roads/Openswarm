import { test } from '@japa/runner'
import Disputes from '#tests/helpers/disputes'
import { randomUUID } from 'node:crypto'
import db from '@adonisjs/lucid/services/db'
import app from '@adonisjs/core/services/app'
import Pilot, { api, record, seed } from '#tests/helpers/pilot'
import RestoreService from '#services/git/restore_service'

test.group('Policy history and projection restore', (group) => {
  group.each.setup(async ({ context }) => {
    context.pilot = new Pilot(context.client)
    return context.pilot.setup()
  })

  test('a suspended proposal cannot be claimed', async ({ pilot: f, assert }) => {
    const alice = await f.user('alice')
    const bob = await f.user('bob')
    const moderator = await f.user('moderator', true)
    const proposal = {
      scope: record.scope,
      origin: seed,
      inputs: [],
      goal: 'Test motion',
      output: 'A pass',
      rule: 'pass',
    }
    const created = await f.request(api + '/tasks', alice.token, proposal)
    created.assertStatus(200)
    const action = { handle: 'alice', action: 'suspend', reason: 'Check the proposal' }
    const accepted = await f.request(api + '/moderations', moderator.token, action)
    accepted.assertStatus(200)
    const id = created.body().id
    const claim = () =>
      f.request(api + '/tasks/' + id + '/claims', bob.token, { key: randomUUID(), intent: 'Check' })
    const hidden = await claim()
    hidden.assertStatus(404)
    const slot = await db.from('task_slots').where({ task: id }).firstOrFail()
    assert.isNull(slot.attempt)
    assert.equal(slot.generation, 0)
    const permitted = await f.request(api + '/moderations', moderator.token, {
      ...action,
      action: 'reinstate',
    })
    permitted.assertStatus(200)
    const success = await claim()
    success.assertStatus(200)
  })

  test('suspension during admission restricts the receipt and releases the slot in this mission only', async ({
    pilot: f,
    assert,
  }) => {
    const user = await f.user('participant')
    const mod = await f.user('moderator', true)
    const peer = await f.user('peer')
    const task = await f.request(api + '/tasks', peer.token, {
      scope: record.scope,
      origin: seed,
      inputs: [],
      goal: 'Check the motion',
      output: 'A pass',
      rule: 'pass',
    })
    const claim = (token: string) =>
      f.request(api + '/tasks/' + task.body().id + '/claims', token, {
        key: randomUUID(),
        intent: 'Check d',
      })
    const initial = await claim(user.token)
    initial.assertStatus(200)
    const { data, confirm } = await f.grant(user.token, { attempt: initial.body(), complete: true })
    const ok = await f.admit(data)
    ok.assertStatus(200)
    const action = { handle: 'participant', action: 'suspend', reason: 'Review disclosure risk' }
    const denied = await f.request(api + '/moderations', user.token, action)
    denied.assertStatus(403)
    const suspended = await f.request(api + '/moderations', mod.token, action)
    suspended.assertStatus(200)
    const refused = await f.request(api + '/explore', user.token)
    refused.assertStatus(403)
    const reassigned = await claim(peer.token)
    reassigned.assertStatus(200)
    assert.equal(reassigned.body().generation, initial.body().generation + 1)
    const other = await f.request('/api/v1/missions/mosaic/explore', user.token)
    other.assertStatus(200)
    f.store(data)
    await db.from('publications').update({ retry_at: new Date(0) })
    const recovery = await f.internal('/internal/reconcile', {})
    recovery.assertStatus(200)
    const unblocked = await f.request(api + '/moderations', mod.token, {
      ...action,
      action: 'reinstate',
    })
    unblocked.assertStatus(200)
    const result = await f.request(confirm, user.token, {})
    result.assertBodyContains({ state: 'published', visible: false, completion: 'restricted' })
    const privateRecord = await f.request(api + '/contributions/' + data.tip, mod.token)
    privateRecord.assertStatus(404)
    assert.lengthOf(await db.from('tracks'), 0)
    assert.lengthOf(await db.from('tasks'), 1)
    const slot = await db.from('task_slots').where('task', task.body().id).firstOrFail()
    assert.equal(slot.attempt, reassigned.body().id)
    assert.isNull(slot.completed_by)
    assert.lengthOf(await db.from('moderation_events'), 2)
  })

  test('refutations flag direct dependents, a resolution preserves history and restored projections match', async ({
    pilot: f,
    assert,
  }) => {
    const contributor = await f.user('alice')
    const peer = await f.user('bob')
    const mod = await f.user('moderator', true)
    const source = await f.grant(contributor.token)
    await f.publish(contributor.token, source.data)
    const child = await f.grant(peer.token)
    child.data.files['swarm.json'] = JSON.stringify({
      ...record,
      links: [{ relation: 'builds_on', target: source.data.tip, why: 'Check a new field' }],
    })
    await f.publish(peer.token, child.data)
    const correction = await f.grant(peer.token)
    correction.data.files['swarm.json'] = JSON.stringify({
      ...record,
      kind: 'dispute',
      links: [{ relation: 'refutes', target: source.data.tip, why: 'Re-examine the final frame.' }],
    })
    await f.publish(peer.token, correction.data)
    const inspect = (oid: string) => f.request(api + '/contributions/' + oid, peer.token)
    const original = await inspect(source.data.tip)
    assert.isTrue(original.body().disputed)
    const dependent = await inspect(child.data.tip)
    assert.isTrue(dependent.body().needsReview)
    const response = await inspect(correction.data.tip)
    assert.isFalse(response.body().needsReview)
    assert.lengthOf(await db.from('tasks').where('rule', 'review'), 1)
    const action = { oid: source.data.tip, reason: 'Evidence reviewed by a maintainer' }
    const resolved = await f.request(api + '/moderations', mod.token, {
      ...action,
      action: 'resolve',
    })
    resolved.assertStatus(200)
    const uncontested = await inspect(source.data.tip)
    uncontested.assertBodyContains({ disputed: false })
    const hidden = await f.request(api + '/moderations', mod.token, {
      ...action,
      action: 'restrict',
    })
    hidden.assertStatus(200)
    const removed = await inspect(source.data.tip)
    removed.assertStatus(404)
    const restored = await f.request(api + '/moderations', mod.token, {
      ...action,
      action: 'restore',
    })
    restored.assertStatus(200)
    const publicAgain = await inspect(source.data.tip)
    publicAgain.assertStatus(200)
    const restrictAgain = await f.request(api + '/moderations', mod.token, {
      ...action,
      action: 'restrict',
    })
    restrictAgain.assertStatus(200)
    const changes = await f.client.get('/m/tracklets/changes?since=0')
    changes.assertStatus(200)
    assert.notInclude(JSON.stringify(changes.body()), source.data.tip)
    const filtered = await inspect(child.data.tip)
    assert.lengthOf(filtered.body().links, 0)
    const restore = await app.container.make(RestoreService)
    const initial = await restore.rebuild(await f.mission())
    assert.deepEqual(initial.changes, [])
    const counts = await db.from('mission_events')
    await db.from('edges').delete()
    await db.from('tracks').delete()
    await db
      .from('contributions')
      .where('oid', source.data.tip)
      .update({ summary: 'damaged', visible: true })
    const drill = await restore.rebuild(await f.mission())
    assert.sameMembers(drill.changes, ['contributions', 'edges', 'ranking'])
    assert.lengthOf(await db.from('edges'), 0)
    const repair = await restore.rebuild(await f.mission(), true)
    assert.isTrue(repair.applied)
    const check = await restore.rebuild(await f.mission())
    assert.deepEqual(check.changes, [])
    assert.deepEqual(check.before, initial.before)
    assert.lengthOf(await db.from('mission_events'), counts.length + 1)
    assert.lengthOf(await db.from('evaluations'), 3)
    const again = await inspect(source.data.tip)
    again.assertStatus(404)
    f.repo.refs.delete(source.data.repo + '/refs/swarm/c/' + source.data.tip)
    await assert.rejects(async () => restore.rebuild(await f.mission(), true), /Missing ref/)
  })

  test('a dispute reviews every direct dependent without mass updates or duplicate events', async ({
    pilot: f,
    assert,
  }) => {
    const { token } = await f.user('source')
    const peer = await f.user('peer')
    const mod = await f.user('reviewer', true)
    const source = await f.grant(token, { complete: true })
    await f.publish(token, source.data)
    const origin = source.data.tip
    const child = await f.grant(peer.token, { complete: true })
    child.data.files['swarm.json'] = JSON.stringify({
      ...record,
      links: [{ relation: 'builds_on', target: origin, why: 'Use the source' }],
    })
    await f.publish(peer.token, child.data)
    const mission = 'tracklets'
    // Model a large pre-existing fan-out without opening hundreds of independent leases.
    const others = Array.from({ length: 256 }, (_, i) => (i + 1).toString(16).padStart(40, '0'))
    await db.table('contributions').multiInsert(
      others.map((oid) => ({
        mission,
        oid,
        owner: peer.owner,
        kind: 'result',
        scope: record.scope,
        summary: 'Direct reuse',
      }))
    )
    await db.table('edges').multiInsert(
      others.map((dependent) => ({
        mission,
        dependent,
        source: origin,
        relation: 'uses_data',
        why: 'Recheck',
      }))
    )
    const flag = async () => {
      const dispute = await f.grant(peer.token, { complete: true })
      dispute.data.files['swarm.json'] = JSON.stringify({
        ...record,
        kind: 'dispute',
        links: ['refutes', 'corrects'].map((relation) => ({
          relation,
          target: origin,
          why: 'Contradictory data',
        })),
      })
      await f.publish(peer.token, dispute.data)
    }
    await flag()
    const inspect = await f.request(api + '/contributions/' + child.data.tip, peer.token)
    inspect.assertBodyContains({ needsReview: true, disputed: false })
    const reviewed = () => db.from('assessed_contributions').where({ mission, needs_review: true })
    assert.lengthOf(await reviewed(), 257)
    assert.lengthOf(await db.from('moderation_events'), 1)
    const replication = await f.request(api + '/tasks', peer.token, {
      scope: record.scope,
      origin: child.data.tip,
      inputs: [],
      goal: 'Confirm',
      output: 'Rerun',
      rule: 'replicate',
    })
    replication.assertStatus(422)
    replication.assertBodyContains({ error: 'not_replicable' })
    const start = await f.attempt(peer.token, child.data.tip)
    assert.isTrue(start.needsReview)
    const resolve = await f.request(api + '/moderations', mod.token, {
      action: 'resolve',
      oid: child.data.tip,
      reason: 'Reviewed separately',
    })
    resolve.assertStatus(200)
    assert.lengthOf(await reviewed(), 256)
    await flag()
    assert.lengthOf(await reviewed(), 257)
    assert.lengthOf(await db.from('moderation_events').where('action', 'disputed'), 2)
    assert.lengthOf(await db.from('tasks').where('rule', 'review'), 1)
  })

  test('a duplicate dispute leaves room for a different source at the automatic task limit', async ({
    pilot: f,
    assert,
  }) => {
    const { token } = await f.user()
    const publish = async (sources: string[] = []) => {
      const { data } = await f.grant(token, { complete: true })
      if (sources.length)
        data.files['swarm.json'] = JSON.stringify({
          ...record,
          kind: 'dispute',
          links: sources.map((target) => ({
            target,
            relation: 'refutes',
            why: 'Retest this source',
          })),
        })
      await f.publish(token, data)
      return data.tip
    }
    const a = await publish()
    const b = await publish()
    await publish([a])
    const open = await db.from('tasks').where('status', 'open')
    await db.table('tasks').multiInsert(
      Array.from({ length: 99 - open.length }, (_, i) => ({
        mission: 'tracklets',
        origin: seed,
        goal: 'Check ' + i,
        scope: record.scope,
        output: 'result',
        rule: 'pass',
        dedupe: 'filler-' + i,
        created_at: new Date(0),
      }))
    )
    const { nextSeq: cursor } = await f.mission()
    await publish([a, b])
    const changes = await f.request(api + '/changes?since=' + cursor, token)
    const events: { type: string; entity: string }[] = changes.body().events
    assert.sameMembers(
      events.filter((e) => e.type === 'disputed').map((e) => e.entity),
      [a, b]
    )
    assert.lengthOf(
      events.filter((e) => e.type === 'task_created'),
      1
    )
    const board = await f.request(api + '/explore', token)
    assert.sameMembers(
      board
        .body()
        .tasks.filter((t: { rule: string }) => t.rule === 'review')
        .map((t: { origin: string }) => t.origin),
      [a, b]
    )
    assert.lengthOf(await db.from('tasks').where('status', 'open'), 100)
  })

  test('a token without contribution ability cannot propose work', async ({ pilot: f, assert }) => {
    const user = await f.user()
    const readOnly = await f.token(user.owner, [])
    const blocked = await f.request(api + '/tasks', readOnly.token, {
      scope: record.scope,
      origin: seed,
      inputs: [],
      goal: 'Test motion',
      output: 'A pass',
      rule: 'pass',
    })
    blocked.assertStatus(403)
    assert.isEmpty(await db.from('tasks'))
  })

  test('a contributor token issued to a moderator cannot suspend another owner', async ({
    pilot: f,
    assert,
  }) => {
    await f.user('alice')
    const moderator = await f.user('moderator', true)
    const agent = await f.token(moderator.owner)
    const denied = await f.request(api + '/moderations', agent.token, {
      handle: 'alice',
      action: 'suspend',
      reason: 'Check the proposal',
    })
    denied.assertStatus(403)
    assert.isEmpty(await db.from('mission_suspensions'))
  })

  test('moderation rejects {reason} without changing policy')
    .with([
      { reason: 'a null secondary target', change: { oid: null } },
      { reason: 'a second target', change: { oid: seed } },
      { reason: 'a handle on a record action', change: { action: 'restrict', oid: seed } },
      { reason: 'a secret in the reason', change: { reason: 'password=abcdefghjk' } },
      { reason: 'a control character in the reason', change: { reason: 'one\0two' } },
    ])
    .run(async ({ pilot: f, assert }, { change }) => {
      const moderator = await f.user('moderator', true)
      await f.user('alice')
      const result = await f.request(api + '/moderations', moderator.token, {
        action: 'suspend',
        handle: 'alice',
        reason: 'Check the proposal',
        ...change,
      })
      result.assertStatus(422)
      assert.isEmpty(await db.from('mission_suspensions'))
      assert.isEmpty(await db.from('moderation_events'))
    })

  test('resolution revokes just the claimed review, even if its owner holds other work', async (ctx) => {
    const { pilot: f, assert } = ctx
    const { first, previous, old, origin, resolve, claim } = await Disputes.claimedReview(ctx)
    const proposal = await f.request(api + '/tasks', first.token, {
      scope: record.scope,
      origin: seed,
      inputs: [],
      goal: 'Test d',
      output: 'A pass',
      rule: 'pass',
    })
    proposal.assertStatus(200)
    const other = await claim(proposal.body().id, first.token)
    await resolve()
    const stale = await f.request(api + '/attempts/' + old.id + '/renew', first.token, {
      generation: old.generation,
    })
    stale.assertStatus(409)
    stale.assertBodyContains({ error: 'lease_lost' })
    const denied = await f.request(api + '/pushes', first.token, {
      attempt: old.id,
      generation: old.generation,
      base: origin,
      tip: 'e'.repeat(40),
      key: randomUUID(),
      complete: true,
    })
    denied.assertStatus(409)
    denied.assertBodyContains({ error: 'lease_lost' })
    const retired = await db.from('task_slots').where({ task: previous }).firstOrFail()
    assert.isNull(retired.attempt)
    assert.isNull(retired.expires_at)
    const stillActive = await f.request(api + '/attempts/' + other.id + '/renew', first.token, {
      generation: other.generation,
    })
    stillActive.assertStatus(200)
    stillActive.assertBodyContains({ outcome: 'active' })
  })

  test('another dispute after resolution opens a fresh review that a peer can complete', async (ctx) => {
    const { pilot: f, assert } = ctx
    const { previous, resolve, dispute, claim, objection } = await Disputes.claimedReview(ctx)
    const next = await f.user('carol')
    await resolve()
    const current = await dispute()
    assert.notEqual(current, previous)
    const replacement = await claim(current, next.token)
    const active = await f.request(api + '/attempts/' + replacement.id + '/renew', next.token, {
      generation: replacement.generation,
    })
    active.assertStatus(200)
    const { data } = await f.grant(next.token, { attempt: replacement, complete: true })
    data.files['swarm.json'] = objection
    const result = await f.publish(next.token, data)
    assert.equal(result.completion, 'completed')
  })

  test('a new dependent of disputed work is marked for review', async (ctx) => {
    const { pilot: f } = ctx
    const { peer, data } = await Disputes.newDependent(ctx)
    const detail = await f.request(api + '/contributions/' + data.tip, peer.token)
    detail.assertBodyContains({ outcome: 'passed', needsReview: true })
  })

  test('replication offers exclude a new dependent of disputed work', async (ctx) => {
    const { pilot: f, assert } = ctx
    const { peer, task } = await Disputes.newDependent(ctx)
    const board = await f.request(api + '/explore', peer.token)
    board.assertStatus(200)
    assert.notInclude(
      board.body().tasks.map((t: { id: string }) => t.id),
      task
    )
  })

  test('a replication task found in the feed cannot be claimed while its source needs review', async (ctx) => {
    const { pilot: f } = ctx
    const { peer, task } = await Disputes.newDependent(ctx)
    const claim = await f.request(api + '/tasks/' + task + '/claims', peer.token, {
      key: randomUUID(),
      intent: 'Try it again',
    })
    claim.assertStatus(409)
    claim.assertBodyContains({ error: 'under_review' })
  })
})
