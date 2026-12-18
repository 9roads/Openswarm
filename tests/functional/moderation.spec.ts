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

  test('suspension during admission restricts the receipt and ends the attempt in this mission only', async ({
    pilot: f,
    assert,
  }) => {
    const user = await f.user('participant')
    const mod = await f.user('moderator', true)
    const initial = await f.request(api + '/attempts', user.token, {
      key: randomUUID(),
      base: seed,
      intent: 'Check',
    })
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
    const attempt = await db.from('attempts').where('id', initial.body().id).firstOrFail()
    assert.equal(attempt.outcome, 'suspended')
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
    assert.isEmpty(await db.from('tasks'))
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
    assert.isEmpty(await db.from('tasks'))
  })

  test('a token without contribution ability cannot propose work', async ({ pilot: f, assert }) => {
    const user = await f.user()
    const readOnly = await f.token(user.owner, [])
    const blocked = await f.request(api + '/attempts', readOnly.token, {
      base: seed,
      key: randomUUID(),
      intent: 'Measure',
    })
    blocked.assertStatus(403)
    assert.isEmpty(await db.from('attempts'))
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

  test('a new dependent of disputed work is marked for review', async (ctx) => {
    const { pilot: f } = ctx
    const { peer, data } = await Disputes.newDependent(ctx)
    const detail = await f.request(api + '/contributions/' + data.tip, peer.token)
    detail.assertBodyContains({ outcome: 'passed', needsReview: true })
  })
})
