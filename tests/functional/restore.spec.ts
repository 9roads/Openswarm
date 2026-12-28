import { test } from '@japa/runner'
import ace from '@adonisjs/core/services/ace'
import db from '@adonisjs/lucid/services/db'
import SwarmRestore from '../../commands/swarm_restore.js'
import Pilot, { api } from '#tests/helpers/pilot'

test.group('Pilot restore command', (group) => {
  group.each.setup(async ({ context }) => {
    context.pilot = new Pilot(context.client)
    return context.pilot.setup()
  })

  group.each.setup(() => {
    ace.ui.switchMode('raw')
    return () => ace.ui.switchMode('normal')
  })

  test('restore refuses to repair projections while the instructions ref is missing', async ({
    pilot: f,
    assert,
  }) => {
    const { token } = await f.user()
    const { data } = await f.grant(token, { complete: true })
    await f.publish(token, data)
    await db.from('tracks').delete()
    const main = data.repo + '/refs/heads/main'
    f.repo.refs.delete(main)
    const blocked = await ace.create(SwarmRestore, ['tracklets', '--apply'])
    await blocked.exec()
    blocked.assertFailed()
    assert.equal(blocked.error?.message, 'missing_mission_instructions')
    assert.isEmpty(await db.from('tracks'))

    f.repo.refs.set(main, 'e'.repeat(40))
    const repair = await ace.create(SwarmRestore, ['tracklets', '--apply'])
    await repair.exec()
    repair.assertSucceeded()
    assert.lengthOf(await db.from('tracks'), 1)
  })

  test('a dry run reports drift on the second page and only --apply writes a repair', async ({
    pilot: f,
    assert,
  }) => {
    const owners = [await f.user('first'), await f.user('second')]
    let last = ''
    for (let index = 0; index < 33; index++) {
      const { token } = owners[index % 2]
      const attempt = index === 32 ? await f.attempt(token, last) : undefined
      const { data } = await f.grant(token, { complete: true, attempt })
      if (index === 32) {
        data.files['swarm.json'] = JSON.stringify({
          ...JSON.parse(data.files['swarm.json']),
          scope: 'field-01',
        })
        data.files['track.json'] = JSON.stringify({ ids: ['q0', 'q1', 'q2', 'q3'] })
      }
      await f.publish(token, data)
      last = data.tip
    }
    const before = await db.from('mission_events').where('type', 'published')
    const edges = () => db.from('edges').where('dependent', last)
    await edges().delete()
    const dryRun = await ace.create(SwarmRestore, ['tracklets'])
    await dryRun.exec()
    dryRun.assertExitCode(1)
    dryRun.assertLogMatches(/"verified": 33/)
    dryRun.assertLogMatches(/"applied": false/)
    dryRun.assertLogMatches(/"changes": \[\s*"edges"\s*\]/)
    assert.isEmpty(await edges())
    const apply = await ace.create(SwarmRestore, ['tracklets', '--apply'])
    await apply.exec()
    apply.assertSucceeded()
    assert.lengthOf(await edges(), 1)
    const clean = await ace.create(SwarmRestore, ['tracklets'])
    await clean.exec()
    clean.assertSucceeded()
    assert.lengthOf(await db.from('mission_events').where('type', 'published'), before.length)
    assert.lengthOf(await db.from('tracks'), 2)
    const board = await f.request(api + '/explore', owners[0].token)
    board.assertStatus(200)
    assert.lengthOf(board.body().items, 8)
  })

  test('restore rejects {reason} without modifying the damaged records')
    .with([
      { reason: 'an inconsistent receipt ref', receipt: { ref: 'refs/heads/main' } },
      { reason: 'an unpublished receipt', receipt: { state: 'admitted' } },
      { reason: 'non-boolean visibility', receipt: { visible: 'true' } },
      { reason: 'a forged receipt verdict', receipt: { verdict: 'failed' } },
      { reason: 'a forged receipt measurement', receipt: { measured: 100 } },
      { reason: 'a forged automatic score', evaluation: { measured: 100 } },
      { reason: 'changed evidence', evaluation: { evidence: { changed: true } } },
      { reason: 'a different checker build', evaluation: { checker: 'changed' } },
      { reason: 'a different outcome', evaluation: { outcome: 'changed' } },
      { reason: 'mismatched input', evaluation: { input_digest: 'changed' } },
      { reason: 'a different dataset', evaluation: { dataset: 'changed' } },
      { reason: 'different parameters', evaluation: { parameters: { changed: true } } },
      { reason: 'a changed evidence digest', evaluation: { evidence_digest: 'changed' } },
    ])
    .run(async ({ pilot: f, assert }, { receipt, evaluation }) => {
      const { token } = await f.user()
      const parent = await f.grant(token, { complete: true })
      await f.publish(token, parent.data)
      const { data } = await f.grant(token, { attempt: await f.attempt(token, parent.data.tip) })
      await f.publish(token, data)
      if (receipt) {
        await db
          .from('publications')
          .where('id', data.push)
          .update({ receipt: db.raw('receipt || ?::jsonb', [JSON.stringify(receipt)]) })
      } else {
        await db.from('evaluations').where('oid', data.tip).update(evaluation)
      }
      const damaged = () =>
        receipt
          ? db.from('publications').where('id', data.push).firstOrFail()
          : db.from('evaluations').where('oid', data.tip).firstOrFail()
      const before = await damaged()
      await db.from('edges').delete()
      const repair = await ace.create(SwarmRestore, ['tracklets', '--apply'])
      await repair.exec()
      repair.assertFailed()
      assert.include(
        repair.error?.message ?? '',
        receipt && !('verdict' in receipt || 'measured' in receipt)
          ? 'Inconsistent SQL receipt'
          : 'Verdict mismatch'
      )
      assert.isEmpty(await db.from('edges'))
      assert.deepEqual(await damaged(), before)
    })

  test('a Mosaic rebuild restores each measured grid and excludes unscored work', async ({
    pilot: f,
    assert,
  }) => {
    const { token } = await f.user()
    const passing = await f.grant(token, { slug: 'mosaic', complete: true })
    await f.publish(token, passing.data)
    const failure = await f.grant(token, { slug: 'mosaic', complete: true })
    failure.data.files['grid.json'] = JSON.stringify({
      rows: ['10000', '11100', '11111', '01110', '00100'],
    })
    await f.publish(token, failure.data)
    const unscored = await f.grant(token, { slug: 'mosaic', complete: true })
    unscored.data.files['swarm.json'] = JSON.stringify({
      ...JSON.parse(unscored.data.files['swarm.json']),
      types: ['hypothesis'],
      metadata: { difference: 'Use alternative inputs', test: 'Compare checker output' },
      links: [{ target: passing.data.tip, relation: 'builds_on', why: 'Use the earlier dataset' }],
    })
    await f.publish(token, unscored.data)
    await db.from('mosaics').delete()
    const apply = await ace.create(SwarmRestore, ['mosaic', '--apply'])
    await apply.exec()
    apply.assertSucceeded()
    apply.assertLogMatches(/"verified": 3/)
    apply.assertLogMatches(/"applied": true/)
    const rows = await db.from('mosaics').orderBy('matched_lines').select('oid', 'matched_lines')
    assert.deepEqual(rows, [
      { oid: failure.data.tip, matched_lines: 7 },
      { oid: passing.data.tip, matched_lines: 10 },
    ])
    const inspected = await f.request(
      '/api/v1/missions/mosaic/contributions/' + failure.data.tip,
      token
    )
    inspected.assertBodyContains({ measured: 7, outcome: 'failed' })
  })

  test('restoring the latest policy per owner keeps only current suspensions', async ({
    pilot: f,
  }) => {
    const mod = await f.user('moderator', true)
    const a = await f.user('alice')
    const b = await f.user('bob')
    for (const [handle, action] of [
      ['alice', 'suspend'],
      ['bob', 'suspend'],
      ['bob', 'reinstate'],
    ]) {
      const policy = await f.request(api + '/moderations', mod.token, {
        handle,
        action,
        reason: 'Review conduct',
      })
      policy.assertStatus(200)
    }
    await db.from('mission_suspensions').delete()
    const apply = await ace.create(SwarmRestore, ['tracklets', '--apply'])
    await apply.exec()
    apply.assertSucceeded()
    apply.assertLogMatches(/"suspensions"/)
    const denied = await f.request(api + '/explore', a.token)
    denied.assertStatus(403)
    const allowed = await f.request(api + '/explore', b.token)
    allowed.assertStatus(200)
  })

  test('a receipt changed during remote verification prevents replacement', async ({
    pilot: f,
    assert,
  }) => {
    const { token } = await f.user()
    const parent = await f.grant(token, { complete: true })
    await f.publish(token, parent.data)
    const { data } = await f.grant(token, { attempt: await f.attempt(token, parent.data.tip) })
    await f.publish(token, data)
    await db.from('edges').delete()
    f.repo.onSnapshot = async () => {
      await db
        .from('publications')
        .where('id', data.push)
        .update({ receipt: db.raw("jsonb_set(receipt,'{visible}','false'::jsonb)") })
    }
    const repair = await ace.create(SwarmRestore, ['tracklets', '--apply'])
    await repair.exec()
    repair.assertFailed()
    assert.include(repair.error?.message ?? '', 'Receipts changed during restore')
    assert.isEmpty(await db.from('edges'))
    const inspected = await f.request(api + '/contributions/' + data.tip, token)
    inspected.assertStatus(200)
  })
})
