import { test } from '@japa/runner'
import app from '@adonisjs/core/services/app'
import RestoreService from '#services/git/restore_service'
import db from '@adonisjs/lucid/services/db'
import swarm from '#config/swarm'
import { digest } from '#lib/protocol'
import PackService from '#missions/pack/pack_service'
import { missionServices } from '#start/missions'
import Pilot, { record, seed } from '#tests/helpers/pilot'

import { api, file, config, prepare } from '#tests/helpers/pack'

test.group('Pack signed execution receipts', (group) => {
  group.each.setup(async ({ context }) => {
    if (
      swarm.bucket !== 'openswarm-artifacts-test' ||
      !swarm.emulator ||
      !['127.0.0.1', 'localhost', 'gcs'].includes(new URL(swarm.emulator).hostname)
    )
      throw new Error('Tests require the local artifact emulator')
    context.pilot = new Pilot(context.client)
    const reset = await context.pilot.setup()
    await db.table('missions').insert({ slug: 'pack', repo: 'test/pack', seed })
    await db
      .table('contributions')
      .insert({ mission: 'pack', oid: seed, scope: 'sensors', kind: 'seed', summary: 'Fixture' })
    const previous = swarm.pack
    swarm.pack = config
    Object.assign(missionServices, { pack: PackService })
    return async () => {
      swarm.pack = previous
      if (!previous) Reflect.deleteProperty(missionServices, 'pack')
      reset()
      for (const row of await db.from('artifacts').where('mission', 'pack')) {
        for (const key of [row.staging, row.object_key]) {
          await fetch(
            swarm.emulator + '/storage/v1/b/' + swarm.bucket + '/o/' + encodeURIComponent(key),
            { method: 'DELETE' }
          )
        }
      }
    }
  })

  test('a fresh peer receipt can reproduce the identical input on an independent attempt', async ({
    pilot: f,
    assert,
  }) => {
    const author = await f.user()
    const peer = await f.user('peer')
    const { data, proof } = await prepare(f, author.token)
    const admission = await f.admit(data)
    admission.assertStatus(200)
    const receipt = await f.publish(author.token, data)
    assert.equal(receipt.measured, file.length + 12)
    const second = await prepare(f, peer.token, { target: data.tip })
    const replay = await f.admit({
      ...second.data,
      files: { ...second.data.files, 'receipt.json': data.files['receipt.json'] },
    })
    replay.assertStatus(422)
    const repeated = await f.publish(peer.token, second.data)
    assert.equal(repeated.verdict, 'passed')
    const detail = await f.request(api + '/contributions/' + data.tip, peer.token)
    detail.assertStatus(200)
    assert.equal(detail.body().replicated, 1)
    assert.deepEqual(detail.body().reports, { confirmed: 1, partial: 0, failed: 0 })
    const board = await f.request(api + '/explore', peer.token)
    board.assertStatus(200)
    assert.equal(board.body().policy, 'research')
    assert.equal(detail.body().evidence.nonce, proof.nonce)
    const reused = await prepare(f, peer.token, { nonce: proof.nonce })
    const conflict = await f.admit(reused.data)
    conflict.assertStatus(422)
  })

  test('signed Pack evidence survives the JSONB key order used at publication', async ({
    pilot: f,
    assert,
  }) => {
    const author = await f.user()
    f.repo.refs.set('test/pack/refs/heads/main', seed)
    const { data } = await prepare(f, author.token)
    await f.publish(author.token, data)
    const service = await app.container.make(RestoreService)
    const checked = await service.rebuild(await f.mission('pack'), false)
    assert.equal(checked.verified, 1)
    assert.deepEqual(checked.changes, [])
  })

  test('Pack preserves measurements without selecting a leader', async ({ pilot: f, assert }) => {
    const author = await f.user()
    const first = await prepare(f, author.token)
    await f.publish(author.token, first.data)
    const second = await prepare(f, author.token, { bytes: 20 })
    await f.publish(author.token, second.data)
    const board = await f.request(api + '/explore', author.token)
    board.assertStatus(200)
    assert.sameMembers(
      board.body().items.map((r: { oid: string }) => r.oid),
      [first.data.tip, second.data.tip]
    )
    for (const item of board.body().items) {
      assert.notProperty(item, 'recommendation')
      assert.isNumber(item.measured)
    }
    assert.notProperty(board.body(), 'tasks')
  })

  test('a mismatched rerun supersedes the peer report and withdraws confirmation', async ({
    pilot: f,
    assert,
  }) => {
    const author = await f.user()
    const peer = await f.user('peer')
    const first = await prepare(f, author.token)
    await f.publish(author.token, first.data)
    const target = first.data.tip
    const passed = await prepare(f, peer.token, { target })
    await f.publish(peer.token, passed.data)
    const negative = await prepare(f, peer.token, { target, decoded: digest('different') })
    negative.data.files['swarm.json'] = JSON.stringify({
      ...record,
      scope: 'sensors',
      kind: 'dispute',
      links: [
        { target, relation: 'refutes', why: 'Restored bytes differ on a fresh isolated rerun' },
      ],
    })
    await f.publish(peer.token, negative.data)
    const detail = await f.request(api + '/contributions/' + target, author.token)
    detail.assertStatus(200)
    assert.isTrue(detail.body().disputed)
    assert.deepEqual(detail.body().reports, { confirmed: 0, partial: 0, failed: 1 })
    assert.equal(detail.body().replicated, 0)
    assert.lengthOf(detail.body().backlinks, 2)
  })

  test('admission rejects {why}')
    .with([
      { why: 'a stale receipt', age: 600000 },
      { why: 'a signed measurement of a different source', source: digest('other') },
      { why: 'an edited score' },
    ])
    .run(async ({ pilot: f }, options) => {
      const { token } = await f.user()
      const { data, trial } = await prepare(f, token, options)
      if (options.why === 'an edited score')
        data.files['trial.json'] = JSON.stringify({ ...trial, bytes: 1 })
      const invalid = await f.admit(data)
      invalid.assertStatus(422)
    })

  test('a signed decoding mismatch remains visible without a score', async ({
    pilot: f,
    assert,
  }) => {
    const { token } = await f.user()
    const { data } = await prepare(f, token, { decoded: digest('mismatch') })
    const receipt = await f.publish(token, data)
    assert.equal(receipt.verdict, 'failed')
    assert.isNull(receipt.measured)
  })

  test('an unsigned note cannot become a scored result', async ({ pilot: f, assert }) => {
    const { token } = await f.user()
    const { data } = await f.grant(token, { slug: 'pack', complete: true })
    const note = { ...record, scope: 'sensors' }
    data.files = { 'swarm.json': JSON.stringify(note), 'trial.json': '{}' }
    const invalid = await f.admit(data)
    invalid.assertStatus(422)
    data.files['swarm.json'] = JSON.stringify({
      ...note,
      metadata: { difference: 'Use alternative inputs', test: 'Compare checker output' },
      links: [{ target: data.base, relation: 'builds_on', why: 'Use the seed dataset' }],
      kind: 'hypothesis',
    })
    const receipt = await f.publish(token, data)
    assert.equal(receipt.verdict, 'unscored')
  })
})
