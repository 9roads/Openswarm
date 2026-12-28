import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import app from '@adonisjs/core/services/app'
import Pilot, { api, instructions } from '#tests/helpers/pilot'
import ReconciliationService from '#services/git/reconciliation_service'

test.group('Git recovery and the signed inbox', (group) => {
  group.each.setup(async ({ context }) => {
    context.pilot = new Pilot(context.client)
    return context.pilot.setup()
  })

  test('an expired lease can recover the {state} grant ID without receiving a ticket')
    .with([{ state: 'requested' }, { state: 'admitted' }])
    .run(async ({ pilot: f, assert }, { state }) => {
      const { token } = await f.user()
      const { input, data, grant } = await f.grant(token, { complete: true })
      if (state === 'admitted') {
        const approval = await f.admit(data)
        approval.assertStatus(200)
        f.store(data)
      }
      await db
        .from('attempts')
        .where({ mission: 'tracklets', id: input.attempt })
        .update({ expires_at: new Date(0) })
      const path = api + '/pushes'
      const retry = await f.request(path, token, input)
      retry.assertStatus(200)
      retry.assertBody({ id: data.push, state, oid: data.tip, error: 'lease_lost' })
      const status = await f.request(path + '/' + data.push, token)
      status.assertStatus(200)
      status.assertBodyContains({ id: data.push, state, expiresAt: grant.expiresAt })
      const confirmation = await f.request(path + '/' + retry.body().id + '/confirm', token, {})
      if (state === 'admitted') {
        confirmation.assertBodyContains({
          id: data.push,
          oid: data.tip,
          state: 'published',
          completion: 'lease_lost',
        })
      } else {
        confirmation.assertBodyContains({ id: data.push, oid: data.tip, state: 'requested' })
        const denied = await f.admit(data)
        denied.assertStatus(409)
      }
      assert.lengthOf(await db.from('publications'), 1)
    })

  test('an expired grant cannot be recovered with a different {field}')
    .with([
      { field: 'agent', error: 'key_reused' },
      { field: 'key', error: 'lease_lost' },
    ])
    .run(async ({ pilot: f }, { field, error }) => {
      const { token, owner } = await f.user()
      const sibling = await f.token(owner)
      const { input } = await f.grant(token)
      await db
        .from('attempts')
        .where({ mission: 'tracklets', id: input.attempt })
        .update({ expires_at: new Date(0) })
      const response = await f.request(
        api + '/pushes',
        field === 'agent' ? sibling.token : token,
        field === 'key' ? { ...input, key: 'another-key' } : input
      )
      response.assertStatus(409)
      response.assertBody({ error })
    })

  test('an authorized parent that became restricted no longer yields a ticket on replay', async ({
    pilot: f,
  }) => {
    const { token } = await f.user()
    const moderator = await f.user('moderator', true)
    const parent = await f.grant(token, { complete: true })
    await f.publish(token, parent.data)
    const attempt = await f.attempt(token, parent.data.tip)
    const { input, data, grant } = await f.grant(token, { attempt })
    const restricted = await f.request(api + '/moderations', moderator.token, {
      action: 'restrict',
      oid: parent.data.tip,
      reason: 'Review disclosure risk',
    })
    restricted.assertStatus(200)
    const replay = await f.request(api + '/pushes', token, input)
    replay.assertStatus(200)
    replay.assertBody({ id: data.push, oid: data.tip, state: 'requested', error: 'invalid_parent' })
    const status = await f.request(api + '/pushes/' + data.push, token)
    status.assertStatus(200)
    status.assertBodyContains({ id: data.push, state: 'requested', expiresAt: grant.expiresAt })
  })

  test('timeouts, admission without a ref and acknowledgement loss retain one receipt', async ({
    pilot: f,
    assert,
  }) => {
    const { token } = await f.user()
    const { data, confirm, input } = await f.grant(token, { complete: true })
    const requested = await f.request(confirm, token, {})
    requested.assertStatus(202)
    requested.assertBodyContains({ state: 'requested', retry: 'push_same_tip' })
    const status = await f.request(requested.body().status, token)
    status.assertStatus(200)
    status.assertBodyContains({ state: 'requested', id: data.push })
    const ok = await f.admit(data)
    ok.assertStatus(200)
    f.repo.unavailable = true
    const uncertain = await f.request(confirm, token, {})
    uncertain.assertStatus(202)
    uncertain.assertBodyContains({ state: 'admitted', retry: 'confirm' })
    f.repo.unavailable = false
    const missing = await f.request(confirm, token, {})
    missing.assertStatus(202)
    missing.assertBodyContains({ state: 'admitted', retry: 'push_same_tip' })
    await db.from('publications').update({ expires_at: new Date(0) })
    const expired = await f.admit(data)
    expired.assertStatus(403)
    const retry = await f.request(api + '/pushes', token, input)
    retry.assertStatus(200)
    assert.equal(retry.body().id, data.push)
    const admitted = await f.admit(data)
    admitted.assertStatus(200)
    f.store(data)
    // The client dies between durable ref creation and confirmation.
    await db.from('publications').update({ retry_at: new Date(0) })
    const reconcile = await f.internal('/internal/reconcile', { audit: true })
    reconcile.assertStatus(200)
    const saved = await f.request(api + '/pushes/' + data.push, token)
    saved.assertBodyContains({ state: 'published', completion: 'completed' })
    const repeat = await f.request(api + '/pushes', token, input)
    assert.deepEqual(repeat.body(), saved.body())
    const replay = await f.request(confirm, token, {})
    assert.deepEqual(replay.body(), saved.body())
    assert.lengthOf(await db.from('mission_events').where('type', 'published'), 1)
    assert.lengthOf(await db.from('mission_events').where('type', 'completed'), 1)
  })

  test('an acknowledged gap survives a database error during expiry', async ({
    pilot: f,
    assert,
  }) => {
    const { token } = await f.user()
    const { data, confirm, input } = await f.grant(token)
    await f.publish(token, data)
    f.repo.refs.delete(data.repo + '/refs/swarm/c/' + data.tip)
    await db
      .from('attempts')
      .where('id', input.attempt)
      .update({ expires_at: new Date(0) })
    const initial = await f.mission()
    const previous = await initial.startAudit()
    await previous.advanceAudit({ after: '~', seen: '~', from: 2 })
    f.repo.gap = [2, 18]
    // Fail the real expiry transaction after the bridge consumes its one-shot
    // gap report, before either promotion or the first audit network call.
    await db.rawQuery(
      "ALTER TABLE attempts ADD CONSTRAINT fail_expiry CHECK (outcome <> 'expired') NOT VALID"
    )
    try {
      const interrupted = await f.internal('/internal/reconcile', {})
      interrupted.assertStatus(503)
    } finally {
      await db.rawQuery('ALTER TABLE attempts DROP CONSTRAINT fail_expiry')
    }
    f.repo.gap = undefined
    const saved = await f.mission()
    assert.equal(saved.auditFrom, 1)
    assert.isNull(saved.auditAfter)
    assert.isNull(saved.auditSeen)
    const retry = await f.internal('/internal/reconcile', {})
    retry.assertStatus(200)
    const held = await f.request(confirm, token, {})
    held.assertStatus(409)
    held.assertBodyContains({ state: 'held', error: 'ref_conflict' })
  })

  test('an older audit cannot clear a new gap after its snapshot', async ({ pilot: f }) => {
    const { token } = await f.user()
    const { data, confirm } = await f.grant(token)
    await f.publish(token, data)
    f.repo.afterAuditSnapshot = async (repo) => {
      if (repo !== data.repo) return
      f.repo.afterAuditSnapshot = undefined
      f.repo.refs.delete(repo + '/refs/swarm/c/' + data.tip)
      f.repo.gap = [2, 18]
      f.repo.unavailable = true
      try {
        const interrupted = await f.internal('/internal/reconcile', {})
        interrupted.assertStatus(503)
      } finally {
        f.repo.gap = undefined
        f.repo.unavailable = false
      }
    }
    const original = await f.internal('/internal/reconcile', { audit: true })
    original.assertStatus(200)
    const resumed = await f.internal('/internal/reconcile', {})
    resumed.assertStatus(200)
    const held = await f.request(confirm, token, {})
    held.assertStatus(409)
    held.assertBodyContains({ state: 'held', error: 'ref_conflict' })
  })

  test('the bridge cannot request an audit with a malformed range')
    .with([[0, 5], [6, 2], [1], [1, 2, 3], [1.5, 2], [1, Number.MAX_SAFE_INTEGER + 1]])
    .run(async ({ pilot: f, assert }, gap) => {
      f.repo.gap = gap
      const result = await f.internal('/internal/reconcile', {})
      result.assertStatus(503)
      assert.isFalse(f.repo.audited)
    })

  test('out-of-order redelivery and a retention gap replay the same finalizer', async ({
    pilot: f,
    assert,
  }) => {
    const { token } = await f.user()
    const { data } = await f.grant(token)
    const approval = await f.admit(data)
    approval.assertStatus(200)
    f.store(data)
    const event = f.event(data, '20')
    const first = {
      ...event,
      ref_name: 'refs/heads/main',
      new: instructions,
      correlation_id: 'bootstrap',
      _walgit: { ...event._walgit, seq: '1' },
    }
    const path = '/internal/git/events'
    const forged = await f.client.post(path).json([event])
    forged.assertStatus(401)
    const notScheduler = await f.client.post('/internal/reconcile').json({ audit: true })
    notScheduler.assertStatus(401)
    const accepted = await f.internal(path, [event, first, event])
    accepted.assertStatus(204)
    const replay = await f.internal(path, [first, event])
    replay.assertStatus(204)
    assert.lengthOf(await db.from('git_events'), 2)
    f.repo.events = [event, first]
    f.repo.gap = [2, 18]
    const recovery = await app.container.make(ReconciliationService)
    const result = await recovery.reconcile(await f.mission())
    assert.isTrue(f.repo.audited)
    assert.equal(result.published, 1)
    assert.equal(result.conflicts, 0)
    assert.deepEqual(result.audit?.issues, [])
    const again = await recovery.reconcile(await f.mission())
    assert.equal(again.published, 0)
    assert.lengthOf(await db.from('git_events').where('state', 'processed'), 2)
    assert.lengthOf(await db.from('mission_events').where('type', 'published'), 1)
  })

  test('a different stored OID is held without overwriting Git or crediting the applicant', async ({
    pilot: f,
    assert,
  }) => {
    const { token } = await f.user()
    const { data, confirm, input } = await f.grant(token)
    const admission = await f.admit(data)
    admission.assertStatus(200)
    const ref = f.store(data)
    const actual = 'e'.repeat(40)
    f.repo.refs.set(data.repo + '/' + ref, actual)
    const conflict = await f.request(confirm, token, {})
    conflict.assertStatus(409)
    conflict.assertBodyContains({ state: 'held', error: 'ref_conflict' })
    const replay = await f.request(api + '/pushes', token, input)
    replay.assertStatus(200)
    replay.assertBody({ id: data.push, oid: data.tip, state: 'held', error: 'ref_conflict' })
    assert.equal(await f.repo.ref(data.repo, ref), actual)
    assert.lengthOf(await db.from('evaluations'), 0)
    assert.lengthOf(await db.from('git_conflicts'), 1)
    const unknown = await f.grant(token)
    f.store(unknown.data)
    const unowned = await f.request(unknown.confirm, token, {})
    unowned.assertStatus(409)
    unowned.assertBodyContains({ state: 'unattributed' })
    assert.lengthOf(await db.from('git_conflicts'), 2)
    assert.lengthOf(await db.from('publications').where('state', 'published'), 0)
  })

  test('an interrupted gap audit resumes and suppresses a previously credited missing ref', async ({
    pilot: f,
    assert,
  }) => {
    const { token } = await f.user()
    const { data, confirm } = await f.grant(token)
    await f.publish(token, data)
    f.repo.refs.delete(data.repo + '/refs/swarm/c/' + data.tip)
    const recovery = await app.container.make(ReconciliationService)
    f.repo.gap = [1, 19]
    f.repo.unavailable = true
    const mission = await f.mission()
    await assert.rejects(() => recovery.reconcile(mission), /Simulated read timeout/)
    f.repo.gap = undefined
    f.repo.unavailable = false
    const result = await recovery.reconcile(await f.mission())
    assert.lengthOf(result.audit!.issues, 1)
    const restored = await f.mission()
    assert.isNull(restored.auditFrom)
    const held = await f.request(confirm, token, {})
    held.assertStatus(409)
    held.assertBodyContains({ state: 'held', error: 'ref_conflict' })
    const row = await db.from('publications').where('id', data.push).firstOrFail()
    assert.equal(row.receipt.state, 'published')
    const hidden = await f.request(api + '/contributions/' + data.tip, token)
    hidden.assertStatus(404)
    await recovery.reconcile(await f.mission(), true)
    assert.lengthOf(await db.from('mission_events').where('type', 'conflict'), 1)
  })

  test('publication during a repository audit stays visible after the older snapshot returns', async ({
    pilot: f,
  }) => {
    const { token } = await f.user()
    const first = await f.grant(token, { complete: true })
    await f.publish(token, first.data)
    const { data } = await f.grant(token, { complete: true })
    f.repo.afterAuditSnapshot = async (repo) => {
      if (repo !== data.repo) return
      await f.publish(token, data)
    }
    const result = await f.internal('/internal/reconcile', { audit: true })
    result.assertStatus(200)
    const receipt = await f.request(api + '/pushes/' + data.push, token)
    receipt.assertBodyContains({ state: 'published' })
    const visible = await f.request(api + '/contributions/' + data.tip, token)
    visible.assertStatus(200)
  })

  test('an incomplete audit holds only explicitly confirmed mismatches', async ({
    pilot: f,
    assert,
  }) => {
    const { token } = await f.user()
    const receipts = []
    for (let i = 0; i < 3; i++) {
      const { data } = await f.grant(token, { complete: true })
      await f.publish(token, data)
      receipts.push(data)
    }
    const [missing, changed, uncertain] = receipts.sort((a, b) => a.tip.localeCompare(b.tip))
    const prefix = 'test/tracklets/refs/swarm/c/'
    f.repo.refs.delete(prefix + missing.tip)
    f.repo.refs.set(prefix + changed.tip, 'e'.repeat(40))
    f.repo.incompleteAt = prefix + uncertain.tip
    const failed = await f.internal('/internal/reconcile', { audit: true })
    failed.assertStatus(503)
    const held = await f.request(api + '/pushes/' + missing.push, token)
    held.assertBodyContains({ state: 'held', error: 'ref_conflict' })
    const divergent = await f.request(api + '/pushes/' + changed.push, token)
    divergent.assertBodyContains({ state: 'held', error: 'ref_conflict' })
    const visible = await f.request(api + '/contributions/' + uncertain.tip, token)
    visible.assertStatus(200)
    f.repo.incompleteAt = undefined
    f.repo.refs.delete(prefix + uncertain.tip)
    const resumed = await f.internal('/internal/reconcile', {})
    resumed.assertStatus(200)
    const result = await f.request(api + '/pushes/' + uncertain.push, token)
    result.assertBodyContains({ state: 'held', error: 'ref_conflict' })
    const replay = await f.internal('/internal/reconcile', { audit: true })
    replay.assertStatus(200)
    const updates = await db
      .from('mission_events')
      .where({ mission: 'tracklets', type: 'conflict' })
      .select('entity')
    assert.sameMembers(
      updates.map(({ entity }) => entity),
      receipts.map((r) => r.push)
    )
  })

  test('updating main refreshes the mission instructions without changing existing research', async ({
    pilot: f,
    assert,
  }) => {
    const { token } = await f.user()
    const { data } = await f.grant(token, { complete: true })
    await f.publish(token, data)
    const current = await f.request(api, token)
    current.assertBodyContains({ instructions })
    const revised = 'e'.repeat(40)
    f.repo.refs.set(data.repo + '/refs/heads/main', revised)
    const recovery = await app.container.make(ReconciliationService)
    const result = await recovery.reconcile(await f.mission(), true)
    assert.deepEqual(result.audit?.issues, [])
    const refreshed = await f.request(api, token)
    refreshed.assertBodyContains({ instructions: revised })
    const original = await f.request(api + '/contributions/' + data.tip, token)
    original.assertBodyContains({ oid: data.tip, parent: null })
  })

  test('missing mission instructions disable only the affected mission', async ({
    pilot: f,
    assert,
  }) => {
    const { token } = await f.user()
    const mission = await f.mission()
    f.repo.refs.delete(mission.repo + '/refs/heads/main')
    const info = await f.request(api, token)
    info.assertStatus(503)
    info.assertBodyContains({ error: 'missing_mission_instructions' })
    const recovery = await app.container.make(ReconciliationService)
    await assert.rejects(() => recovery.reconcile(mission, true), /Missing mission instructions/)
    const enabled = await db.from('missions').where('enabled', true)
    assert.deepEqual(
      enabled.map((m) => m.slug),
      ['mosaic']
    )
  })

  test('an unavailable bridge returns 503 while other missions make progress', async ({
    pilot: f,
    assert,
  }) => {
    f.repo.paused = 'test/tracklets'
    const result = await f.internal('/internal/reconcile', {})
    result.assertStatus(503)
    assert.deepEqual(
      result.body().results.map((r: { mission: string; bridge: boolean }) => [r.mission, r.bridge]),
      [
        ['mosaic', true],
        ['tracklets', false],
      ]
    )
    await db.from('missions').where({ slug: 'tracklets' }).update({ enabled: false })
    const enabled = await f.internal('/internal/reconcile', { audit: true })
    enabled.assertStatus(200)
    assert.lengthOf(enabled.body().results, 1)
    assert.equal(enabled.body().results[0].mission, 'mosaic')
  })

  test('an invalid audit page cannot advance a durable WAL cursor', async ({
    pilot: f,
    assert,
  }) => {
    f.repo.auditPage = { through: 21, head: 20 }
    const failed = await f.internal('/internal/reconcile', { audit: true })
    failed.assertStatus(503)
    const interrupted = await f.mission()
    assert.equal(Number(interrupted.auditFrom), 1)
    f.repo.auditPage = { through: 10, head: 20 }
    const retry = await f.internal('/internal/reconcile', {})
    retry.assertStatus(200)
    const halfway = await f.mission()
    assert.equal(Number(halfway.auditFrom), 11)
    assert.equal(halfway.auditAfter, '~')
    assert.equal(halfway.auditSeen, '~')
    f.repo.auditPage = { through: 8, head: 20 }
    const regression = await f.internal('/internal/reconcile', {})
    regression.assertStatus(503)
    const unchanged = await f.mission()
    assert.equal(Number(unchanged.auditFrom), 11)
    f.repo.auditPage = undefined
    const next = await f.internal('/internal/reconcile', {})
    next.assertStatus(200)
    const complete = await f.mission()
    assert.isNull(complete.auditFrom)
    assert.isNull(complete.auditAfter)
    assert.isNull(complete.auditSeen)
  })

  test('a signed batch containing a {reason} repository is rejected as a unit')
    .with([
      { reason: 'disabled', repo: 'test/mosaic' },
      { reason: 'missing', repo: 'test/unlisted' },
    ])
    .run(async ({ pilot: f, assert }, { repo }) => {
      const { token } = await f.user()
      const { data } = await f.grant(token)
      const event = f.event(data)
      await db.from('missions').where('slug', 'mosaic').update({ enabled: false })
      const rejected = await f.internal('/internal/git/events', [event, { ...event, repo }])
      rejected.assertStatus(404)
      assert.isEmpty(await db.from('git_events'))
      const sweep = await f.internal('/internal/reconcile', {})
      sweep.assertStatus(200)
      assert.equal(sweep.body().results[0].events, 0)
    })

  test('a signed Git event rejects {reason} in a correlation ID')
    .with([
      { reason: 'control characters', value: 'x\nline' },
      { reason: 'a lone surrogate', value: '\udffe' },
    ])
    .run(async ({ pilot: f, assert }, { value }) => {
      const { token } = await f.user()
      const { data } = await f.grant(token)
      const rejected = await f.internal('/internal/git/events', [
        { ...f.event(data), correlation_id: value },
      ])
      rejected.assertStatus(422)
      assert.isEmpty(await db.from('git_events'))
    })

  test('a repeated mismatch for the same ref creates a single conflict', async ({
    pilot: f,
    assert,
  }) => {
    const { token } = await f.user()
    const { data } = await f.grant(token)
    const received = await f.internal('/internal/git/events', [
      f.event(data, '5'),
      f.event(data, '6'),
    ])
    received.assertStatus(204)
    const sweep = await f.internal('/internal/reconcile', {})
    sweep.assertStatus(200)
    assert.lengthOf(await db.from('git_conflicts').where({ mission: 'tracklets' }), 1)
    assert.lengthOf(await db.from('git_events').where('state', 'held'), 2)
    assert.isEmpty(await db.from('evaluations'))
  })

  test('a bad audit page with {reason} preserves the two cursors')
    .with([
      { reason: 'a foreign readback', patch: { repo: 'test/other' } },
      {
        reason: 'a different checked name',
        patch: { checked: [{ name: 'refs/swarm/c/' + instructions, oid: null }] },
      },
      { reason: 'a missing readback value', patch: { checked: [{ name: 'refs/heads/main' }] } },
      {
        reason: 'a malformed readback value',
        patch: { checked: [{ name: 'refs/heads/main', oid: '123' }] },
      },
      {
        reason: 'an unrequested readback',
        patch: {
          checked: [
            { name: 'refs/heads/main', oid: instructions },
            { name: 'refs/heads/main', oid: null },
          ],
        },
      },
      { reason: 'a string sequence', patch: { through: '10' } },
      { reason: 'a negative head', patch: { head: -1 } },
      { reason: 'a malformed name', patch: { refs: [{ name: 'HEAD', oid: instructions }] } },
      { reason: 'a malformed OID', patch: { refs: [{ name: 'refs/heads/main', oid: '123' }] } },
      {
        reason: 'repeated refs',
        patch: { refs: Array(2).fill({ name: 'refs/heads/main', oid: instructions }) },
      },
      {
        reason: 'unordered refs',
        patch: {
          refs: [
            { name: 'refs/swarm/c/' + instructions, oid: instructions },
            { name: 'refs/heads/main', oid: instructions },
          ],
        },
      },
      {
        reason: 'too many refs',
        patch: {
          refs: Array.from({ length: 101 }, (_, i) => ({
            name: 'refs/swarm/c/' + i.toString(16).padStart(40, '0'),
            oid: instructions,
          })),
        },
      },
    ])
    .run(async ({ pilot: f, assert }, { patch }) => {
      f.repo.auditPage = patch
      const failed = await f.internal('/internal/reconcile', { audit: true })
      failed.assertStatus(503)
      const interrupted = await f.mission()
      assert.equal(Number(interrupted.auditFrom), 1)
      assert.isNull(interrupted.auditAfter)
      assert.isNull(interrupted.auditSeen)
      assert.isEmpty(await db.from('git_conflicts'))
      f.repo.auditPage = undefined
      const retry = await f.internal('/internal/reconcile', {})
      retry.assertStatus(200)
      const recovered = await f.mission()
      assert.isNull(recovered.auditFrom)
    })
})
