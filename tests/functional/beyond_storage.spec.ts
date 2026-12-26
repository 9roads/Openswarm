import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import swarm from '#config/swarm'
import LfsPilot, { object } from '#tests/helpers/lfs'
import BeyondPilot, { api, mission, sharedSlice, instructions } from '#tests/helpers/beyond'

const mib = 1024 ** 2
const cap = 100 * 1024 * mib
test.group('Beyond Neptune storage policy', (group) => {
  group.each.setup(async ({ context }) => {
    context.beyond = new BeyondPilot(context.client)
    return context.beyond.setup()
  })
  group.each.setup(() => {
    const previous = swarm.beyondSharing
    return () => {
      swarm.beyondSharing = previous
    }
  })

  test('a declaration with a mismatched {field} cannot reserve a slice')
    .with(['path', 'size', 'hash', 'shared digest'].map((field) => ({ field })))
    .run(async ({ beyond: f, assert }, { field }) => {
      const { token } = await f.user()
      const work = sharedSlice([200])
      const row = work.inputs![0]
      if (field === 'path') row.share!.path = 'data/wrong.fits'
      if (field === 'size') row.bytes++
      if (field === 'hash') {
        row.sha256 = 'b'.repeat(64)
        row.share!.sha256 = row.sha256
      }
      if (field === 'shared digest') row.share!.sha256 = 'b'.repeat(64)
      const { prepared } = await f.prepare(token, work, 422)
      prepared.assertBodyContains({
        error: field === 'shared digest' ? 'invalid_shared_digest' : 'unmatched_slice',
      })
      assert.isEmpty(await db.from('artifacts').where({ mission }))
    })

  test('two owners racing for the last bytes cannot exceed the 100 GiB reservation', async ({
    beyond: f,
    assert,
  }) => {
    const a = await f.user()
    const b = await f.user('peer')
    await db
      .from('missions')
      .where({ slug: mission })
      .update({ artifact_bytes: cap - mib })
    const offers = await Promise.all([
      f.prepare(a.token, sharedSlice([mib], 'a'), null),
      f.prepare(b.token, sharedSlice([mib], 'b'), null),
    ])
    assert.sameMembers(
      offers.map((o) => o.prepared.status()),
      [200, 429]
    )
    const ledger = await db.from('missions').where({ slug: mission }).firstOrFail()
    assert.equal(Number(ledger.artifact_bytes), cap)
    assert.lengthOf(await db.from('artifacts').where({ mission }), 1)
    assert.lengthOf(await db.from('research_transfers').where({ mission }), 1)
    const index = offers[0].prepared.status() === 200 ? 0 : 1
    const account = index === 0 ? a : b
    const replay = await f.request(api + '/transfers', account.token, offers[index].input)
    replay.assertStatus(200)
    assert.equal(replay.body().id, offers[index].prepared.body().id)
    const oid = await f.submit(account.token, { summary: 'The archive was not reachable.' })
    assert.lengthOf(oid, 40)
  })

  test('the complete tree and the owner ledger are checked before reserving anything', async ({
    beyond: f,
    assert,
  }) => {
    const { token, owner } = await f.user()
    await f.prepare(token, sharedSlice([8 * mib, 8 * mib, 1]), 413)
    await f.prepare(token, sharedSlice([8 * mib + 1]), 413)
    await db.table('artifact_usage').insert({ mission, owner, bytes: 128 * mib - 1 })
    await f.prepare(token, sharedSlice([2]), 429)
    const account = await db.from('artifact_usage').where({ mission, owner }).firstOrFail()
    assert.equal(Number(account.bytes), 128 * mib - 1)
    assert.isEmpty(await db.from('artifacts').where({ mission }))
    assert.isEmpty(await db.from('research_transfers').where({ mission }))
    const other = await f.user('peer')
    await f.prepare(other.token, sharedSlice([8 * mib, 8 * mib]))
    const full = await db.from('missions').where({ slug: mission }).firstOrFail()
    assert.equal(Number(full.artifact_bytes), 16 * mib)
  })

  test('the mission descriptor reports a sharing pause', async ({ beyond: f, assert }) => {
    const { token } = await f.user()
    const enabled = await f.request(api, token)
    enabled.assertStatus(200)
    assert.isTrue(enabled.body().lfsWrites)
    swarm.beyondSharing = false
    const info = await f.request(api, token)
    info.assertStatus(200)
    assert.isFalse(info.body().lfsWrites)
  })

  test('a sharing pause prevents preparation of a new upload', async ({ beyond: f }) => {
    const { token } = await f.user()
    swarm.beyondSharing = false
    const { prepared } = await f.prepare(token, sharedSlice([112]), 403)
    prepared.assertBody({ error: 'lfs_writes_paused' })
  })

  test('pausing after a verified upload and ticket still denies the exact snapshot at admission', async ({
    beyond: f,
  }) => {
    const { token } = await f.user()
    const { data, push } = await f.readySlice(token)
    const ticket = await f.request(api + '/pushes', token, push)
    ticket.assertStatus(200)
    data.push = ticket.body().id
    swarm.beyondSharing = false
    const rejected = await f.admit(data)
    rejected.assertStatus(403)
    rejected.assertBodyContains({ error: 'lfs_writes_paused' })
    swarm.beyondSharing = true
    const accepted = await f.admit(data)
    accepted.assertStatus(200)
  })

  test('a sharing pause leaves text-only publication available', async ({ beyond: f, assert }) => {
    const { token } = await f.user()
    swarm.beyondSharing = false
    const oid = await f.submit(token)
    assert.notEqual(oid, instructions)
  })

  test('a sharing pause still allows replay of the original reservation', async ({ beyond: f }) => {
    const { token } = await f.user()
    const { prepared, input } = await f.prepare(token, sharedSlice([200]))
    swarm.beyondSharing = false
    const replay = await f.request(api + '/transfers', token, input)
    replay.assertStatus(200)
    replay.assertBody({
      id: prepared.body().id,
      state: 'uploading',
      missing: input.available,
      expiresAt: prepared.body().expiresAt,
    })
  })

  test('a sharing pause denies upload credentials for an existing reservation', async ({
    beyond: f,
  }) => {
    const { token } = await f.user()
    const { prepared } = await f.prepare(token, sharedSlice([200]))
    swarm.beyondSharing = false
    const denied = await f.request(api + '/lfs/credentials', token, {
      operation: 'upload',
      transfer: prepared.body().id,
    })
    denied.assertStatus(403)
    denied.assertBody({ error: 'lfs_writes_paused' })
  })

  test('a sharing pause denies upload actions on a previously issued grant', async ({
    beyond: f,
    assert,
  }) => {
    const { token } = await f.user()
    const { prepared, input } = await f.prepare(token, sharedSlice([200]))
    const grant = { operation: 'upload', transfer: prepared.body().id }
    const issued = await f.request(api + '/lfs/credentials', token, grant)
    issued.assertStatus(200)
    swarm.beyondSharing = false
    const objects = input.manifest.flatMap((entry) => (entry.lfs ? [entry.lfs] : []))
    const lfs = new LfsPilot(f.client)
    const batch = await lfs.batch(issued.body().token, { operation: 'upload', objects }, api)
    batch.assertStatus(403)
    batch.assertBody({ message: 'LFS request refused' })
    const artifact = await db.from('artifacts').where({ mission }).firstOrFail()
    assert.isNull(artifact.upload_until)
  })

  test('a sharing pause still allows download credentials', async ({ beyond: f }) => {
    const { token } = await f.user()
    swarm.beyondSharing = false
    const download = await f.request(api + '/lfs/credentials', token, { operation: 'download' })
    download.assertStatus(200)
    const lfs = new LfsPilot(f.client)
    const batch = await lfs.batch(
      download.body().token,
      { operation: 'download', objects: [object] },
      api
    )
    batch.assertStatus(200)
  })

  test('an upload completed before the pause cannot obtain a fresh push ticket', async ({
    beyond: f,
    assert,
  }) => {
    const { token } = await f.user()
    const { push } = await f.readySlice(token)
    swarm.beyondSharing = false
    const ticket = await f.request(api + '/pushes', token, push)
    ticket.assertStatus(403)
    ticket.assertBodyContains({ error: 'lfs_writes_paused' })
    assert.isEmpty(await db.from('publications').where({ mission }))
  })

  test('a {kind} source cannot authorize an upload or an evidence link')
    .with([{ kind: 'foreign' }, { kind: 'hidden' }])
    .run(async ({ beyond: f, assert }, { kind }) => {
      const { token } = await f.user()
      const other = await f.user('peer')
      let target: string
      if (kind === 'hidden') {
        target = await f.submit(token)
        const mod = await f.user('moderator', true)
        await f.moderate(mod.token, 'restrict', { oid: target })
      } else {
        const { data } = await f.grant(token, { complete: true })
        await f.publish(token, data)
        target = data.tip
      }
      const response = await f.prepare(
        other.token,
        {
          ...sharedSlice([200]),
          links: [{ target, relation: 'uses_data', why: 'Verify file provenance.' }],
        },
        422
      )
      response.prepared.assertBodyContains({ error: 'unknown_source' })
      assert.isEmpty(await db.from('artifacts').where({ mission }))
    })
})
