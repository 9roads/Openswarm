import { test } from '@japa/runner'
import { randomBytes, randomUUID } from 'node:crypto'
import db from '@adonisjs/lucid/services/db'
import swarm from '#config/swarm'
import ace from '@adonisjs/core/services/ace'
import encryption from '@adonisjs/core/services/encryption'
import SwarmRestore from '../../commands/swarm_restore.js'
import Pilot, { api } from '#tests/helpers/pilot'
import { digest } from '#lib/protocol'
import {
  mediaType,
  path,
  pendingUpload,
  reservedBytes,
  useArtifactStorage,
  verifiedReplay,
} from '#tests/helpers/artifact_storage'

test.group('Direct artifacts on the isolated GCS emulator', (group) => {
  group.each.setup(async ({ context }) => {
    if (
      swarm.bucket !== 'openswarm-artifacts-test' ||
      !swarm.emulator ||
      !['127.0.0.1', 'localhost', 'gcs'].includes(new URL(swarm.emulator).hostname)
    )
      throw new Error('Artifact tests require a local test bucket')
    context.pilot = new Pilot(context.client)
    const reset = await context.pilot.setup()
    return async () => {
      reset()
      for (const row of await db.from('artifacts')) {
        for (const key of [row.staging, row.object_key])
          await fetch(
            swarm.emulator + '/storage/v1/b/' + swarm.bucket + '/o/' + encodeURIComponent(key),
            { method: 'DELETE' }
          )
      }
    }
  })

  test('a repeated reservation recovers the original upload session', async ({
    pilot: f,
    assert,
  }) => {
    const { token } = await f.user()
    const bytes = randomBytes(64)
    const file = { sha256: digest(bytes), size: bytes.length, mediaType }
    const request = { ...file, key: randomUUID() }
    const initial = await f.request(path, token, request)
    initial.assertStatus(200)
    const retry = await f.request(path, token, request)
    retry.assertStatus(200)
    retry.assertHeader('cache-control', 'no-store')
    const { id, url } = retry.body()
    assert.equal(id, initial.body().id)
    assert.equal(url, initial.body().url)
    const result = await fetch(url.replace(swarm.emulatorPublic, swarm.emulator!), {
      method: 'PUT',
      body: new Uint8Array(bytes),
    })
    assert.isTrue(result.ok)
    const verified = await f.request(path + '/' + id + '/complete', token, {})
    verified.assertStatus(200)
    verified.assertBody({ v: 1, artifact: id, ...file })
  })

  test('a failed session initiation can retry against the committed reservation', async ({
    pilot: f,
    assert,
  }) => {
    const { token, owner } = await f.user()
    const input = { sha256: digest('a'), size: 1, mediaType, key: randomUUID() }
    // Make storage refuse the initial request after PostgreSQL commits.
    const bucket = swarm.bucket
    try {
      swarm.bucket = 'missing-' + randomUUID()
      const failed = await f.request(path, token, input)
      failed.assertStatus(503)
      failed.assertBody({ error: 'artifact_unavailable' })
    } finally {
      swarm.bucket = bucket
    }
    const reserved = await db
      .from('artifacts')
      .where({ mission: 'mosaic', owner, request_key: input.key })
      .firstOrFail()
    const retry = await f.request(path, token, input)
    retry.assertStatus(200)
    assert.equal(retry.body().id, reserved.id)
    const upload = await fetch(retry.body().url.replace(swarm.emulatorPublic, swarm.emulator!), {
      method: 'PUT',
      body: 'a',
    })
    assert.isTrue(upload.ok)
    const verified = await f.request(path + '/' + reserved.id + '/complete', token, {})
    verified.assertStatus(200)
    const mission = await f.mission('mosaic')
    assert.equal(Number(mission.artifactBytes), 1)
  })

  test('a concurrent retry cannot recreate staging after verification', async ({
    pilot: f,
    assert,
  }) => {
    const { row, replay } = await verifiedReplay(f)
    const late = await replay()
    assert.equal(late.status, 404)
    const staged = await fetch(
      swarm.emulator + '/storage/v1/b/' + swarm.bucket + '/o/' + encodeURIComponent(row.staging)
    )
    assert.equal(staged.status, 404)
  })

  test('concurrent collectors refund a retried upload once', async ({ pilot: f, assert }) => {
    const { key, row } = await verifiedReplay(f)
    const object =
      swarm.emulator + '/storage/v1/b/' + swarm.bucket + '/o/' + encodeURIComponent(row.object_key)
    const before = await fetch(object)
    assert.equal(before.status, 200)
    assert.deepEqual(await reservedBytes(f, key.owner), { owner: 1, mission: 1 })
    await db
      .from('artifacts')
      .where(key)
      .update({ created_at: new Date(0) })
    const passes = await Promise.all([
      f.internal('/internal/reconcile', {}),
      f.internal('/internal/reconcile', {}),
    ])
    for (const pass of passes) pass.assertStatus(200)
    const after = await fetch(object)
    assert.equal(after.status, 404)
    assert.deepEqual(await reservedBytes(f, key.owner), { owner: 0, mission: 0 })
  })

  test('a session issued after collection cannot escape to the client', async ({
    pilot: f,
    assert,
    cleanup,
  }) => {
    const storage = await useArtifactStorage(cleanup, { delayIssuance: true })
    const { token, owner } = await f.user()
    const input = { sha256: digest('a'), size: 1, mediaType, key: randomUUID() }
    const pending = f.request(path, token, input).send()
    try {
      const staging = await Promise.race([storage.issued, pending])
      if (typeof staging !== 'string') throw new Error('Expected a pending storage request')
      await db
        .from('artifacts')
        .where({ mission: 'mosaic', owner, staging, request_key: input.key })
        .update({ created_at: new Date(0) })
      const sweep = await f.internal('/internal/reconcile', {})
      sweep.assertStatus(200)
      const result = sweep.body().results.find((r: { mission: string }) => r.mission === 'mosaic')
      assert.equal(result.collected, 1)
    } finally {
      storage.release()
    }
    const response = await pending
    response.assertStatus(409)
    response.assertBody({ error: 'reservation_closed' })
  })

  test('competing retries consume the owner quota once', async ({ pilot: f, assert }) => {
    const { token } = await f.user()
    const input = { sha256: digest('first'), size: 512 * 1024 * 1024, mediaType, key: randomUUID() }
    const [first, retry] = await Promise.all([
      f.request(path, token, input),
      f.request(path, token, input),
    ])
    first.assertStatus(200)
    retry.assertStatus(200)
    assert.equal(first.body().id, retry.body().id)
    const second = await f.request(path, token, { ...input, key: randomUUID() })
    second.assertStatus(200)
    const over = await f.request(path, token, { ...input, key: randomUUID(), size: 1 })
    over.assertStatus(429)
    over.assertBody({ error: 'artifact_quota' })
  })

  test('a reservation key belongs to one owner', async ({ pilot: f, assert }) => {
    const alice = await f.user('alice')
    const bob = await f.user('bob')
    const input = { sha256: digest('a'), size: 1, mediaType, key: randomUUID() }
    const first = await f.request(path, alice.token, input)
    first.assertStatus(200)
    const other = await f.request(path, bob.token, input)
    other.assertStatus(200)
    assert.notEqual(first.body().id, other.body().id)
  })

  test('a {problem} key fails before reserving storage')
    .with([
      { problem: 'missing', key: undefined },
      { problem: 'malformed', key: 'not-a-uuid' },
    ])
    .run(async ({ pilot: f, assert }, { key }) => {
      const { token, owner } = await f.user()
      const response = await f.request(path, token, {
        sha256: digest('a'),
        size: 1,
        mediaType,
        key,
      })
      response.assertStatus(422)
      assert.isEmpty(await db.from('artifacts').where({ owner }))
    })

  test('the original reservation key cannot authorize another {field}')
    .with([
      { field: 'digest', changed: { sha256: digest('b') } },
      { field: 'byte count', changed: { size: 2 } },
      { field: 'media type', changed: { mediaType: 'text/plain' } },
    ])
    .run(async ({ pilot: f }, { changed }) => {
      const { token } = await f.user()
      const input = { sha256: digest('a'), size: 1, mediaType, key: randomUUID() }
      const first = await f.request(path, token, input)
      first.assertStatus(200)
      const conflict = await f.request(path, token, { ...input, ...changed })
      conflict.assertStatus(409)
      conflict.assertBody({ error: 'key_reused' })
    })

  test('a verified artifact cannot issue another upload session', async ({ pilot: f, assert }) => {
    const { token } = await f.user()
    const input = { sha256: digest('a'), size: 1, mediaType, key: randomUUID() }
    const start = await f.request(path, token, input)
    start.assertStatus(200)
    const { id, url } = start.body()
    const result = await fetch(url.replace(swarm.emulatorPublic, swarm.emulator!), {
      method: 'PUT',
      body: 'a',
    })
    assert.isTrue(result.ok)
    const completed = await f.request(path + '/' + id + '/complete', token, {})
    completed.assertStatus(200)
    const retry = await f.request(path, token, input)
    retry.assertStatus(409)
    retry.assertBody({ error: 'reservation_closed' })
  })

  test('a collected reservation cannot reopen a retired staging key', async ({ pilot: f }) => {
    const { token } = await f.user()
    const input = { sha256: digest('a'), size: 1, mediaType, key: randomUUID() }
    const first = await f.request(path, token, input)
    first.assertStatus(200)
    await db
      .from('artifacts')
      .where({ mission: 'mosaic', id: first.body().id })
      .update({ created_at: new Date(0) })
    const collected = await f.internal('/internal/reconcile', {})
    collected.assertStatus(200)
    const retry = await f.request(path, token, input)
    retry.assertStatus(409)
    retry.assertBody({ error: 'reservation_closed' })
  })

  test('an expired session cannot be replayed while waiting for collection', async ({
    pilot: f,
  }) => {
    const { token, owner } = await f.user()
    const input = { sha256: digest('a'), size: 1, mediaType, key: randomUUID() }
    const start = await f.request(path, token, input)
    start.assertStatus(200)
    await db
      .from('artifacts')
      .where({ mission: 'mosaic', owner, id: start.body().id })
      .update({ created_at: new Date(0), upload_until: new Date(0) })
    const replay = await f.request(path, token, input)
    replay.assertStatus(409)
    replay.assertBody({ error: 'reservation_closed' })
  })

  test('the pending grant is encrypted for its owner and object', async ({ pilot: f, assert }) => {
    const { key, url } = await pendingUpload(f)
    const pending = await db.from('artifacts').where(key).firstOrFail()
    assert.isString(pending.upload_session)
    const grant = new URL(url).searchParams.get('upload_id')!
    assert.notInclude(JSON.stringify(pending), grant)
    const purpose = `swarm-upload:${swarm.bucket}:${key.owner}:${pending.staging}`
    assert.equal(encryption.decrypt<string>(pending.upload_session, purpose), new URL(url).search)
    assert.isNull(encryption.decrypt(pending.upload_session, purpose + '-other'))
  })

  test('completion discards the stored grant', async ({ pilot: f, assert }) => {
    const { key, url, token } = await pendingUpload(f)
    const upload = await fetch(url.replace(swarm.emulatorPublic, swarm.emulator!), {
      method: 'PUT',
      body: 'a',
    })
    assert.isTrue(upload.ok)
    const completed = await f.request(path + '/' + key.id + '/complete', token, {})
    completed.assertStatus(200)
    const verified = await db.from('artifacts').where(key).firstOrFail()
    assert.isNull(verified.upload_session)
  })

  test('a {condition} stored session cannot authorize a replacement grant')
    .with([
      { condition: 'missing', session: null },
      { condition: 'corrupt', session: 'unreadable' },
    ])
    .run(async ({ pilot: f }, { session }) => {
      const { token, key, input } = await pendingUpload(f)
      await db.from('artifacts').where(key).update({ upload_session: session })
      const replay = await f.request(path, token, input)
      replay.assertStatus(503)
      replay.assertBody({ error: 'artifact_unavailable' })
    })

  test('collecting an abandoned upload revokes the original session', async ({
    pilot: f,
    cleanup,
    assert,
  }) => {
    await useArtifactStorage(cleanup)
    const { key, url } = await pendingUpload(f)
    assert.equal(new URL(url).origin, swarm.emulator)
    await db
      .from('artifacts')
      .where(key)
      .update({ created_at: new Date(0) })
    const sweep = await f.internal('/internal/reconcile', {})
    sweep.assertStatus(200)
    const late = await fetch(url, { method: 'PUT', body: 'a', redirect: 'manual' })
    assert.equal(late.status, 410)
  })

  test('a storage outage during cancellation keeps the live session charged', async ({
    pilot: f,
    cleanup,
    assert,
  }) => {
    await useArtifactStorage(cleanup, { failCancellation: true })
    const { key, url } = await pendingUpload(f)
    assert.equal(new URL(url).origin, swarm.emulator)
    await db
      .from('artifacts')
      .where(key)
      .update({ created_at: new Date(0) })
    const sweep = await f.internal('/internal/reconcile', {})
    sweep.assertStatus(503)
    const late = await fetch(url, { method: 'PUT', body: 'a', redirect: 'manual' })
    assert.equal(late.status, 200)
    assert.deepEqual(await reservedBytes(f, key.owner), { owner: 1, mission: 1 })
  })

  test('collection retains an unreadable session while it could still accept writes', async ({
    pilot: f,
    assert,
  }) => {
    const { key } = await pendingUpload(f)
    await db
      .from('artifacts')
      .where(key)
      .update({ upload_session: 'unreadable', created_at: new Date(0) })
    const blocked = await f.internal('/internal/reconcile', {})
    blocked.assertStatus(503)
    assert.deepEqual(await reservedBytes(f, key.owner), { owner: 1, mission: 1 })
  })

  test('an unreadable session stays charged during the grace period after expiry', async ({
    pilot: f,
    assert,
  }) => {
    const { key } = await pendingUpload(f)
    await db
      .from('artifacts')
      .where(key)
      .update({
        upload_session: 'unreadable',
        created_at: new Date(0),
        upload_until: db.raw("clock_timestamp() - interval '30 minutes'"),
        retry_at: new Date(0),
      })
    const blocked = await f.internal('/internal/reconcile', {})
    blocked.assertStatus(503)
    assert.deepEqual(await reservedBytes(f, key.owner), { owner: 1, mission: 1 })
  })

  test('a collector can refund an unreadable session after provider expiry and grace', async ({
    pilot: f,
    assert,
  }) => {
    const { key } = await pendingUpload(f)
    await db
      .from('artifacts')
      .where(key)
      .update({ upload_session: 'unreadable', created_at: new Date(0) })
    const blocked = await f.internal('/internal/reconcile', {})
    blocked.assertStatus(503)
    await db
      .from('artifacts')
      .where(key)
      .update({ upload_until: new Date(0), retry_at: new Date(0) })
    const expired = await f.internal('/internal/reconcile', {})
    expired.assertStatus(200)
    assert.deepEqual(await reservedBytes(f, key.owner), { owner: 0, mission: 0 })
    const deleted = await db.from('artifacts').where(key).firstOrFail()
    assert.isNull(deleted.upload_session)
  })

  test('a direct upload can pause, resume and bind a tiny pointer to the authenticated owner', async ({
    pilot: f,
    assert,
  }) => {
    const { token } = await f.user('researcher')
    const peer = await f.user('peer')
    const file = randomBytes(1024 * 1024)
    const input = { sha256: digest(file), size: file.length, mediaType }
    const disabled = await f.request(api + '/artifacts', token, { ...input, key: randomUUID() })
    disabled.assertStatus(403)
    const start = await f.request(path, token, { ...input, key: randomUUID() })
    start.assertStatus(200)
    start.assertHeader('cache-control', 'no-store')
    const { id, url } = start.body()
    const direct = url.replace(swarm.emulatorPublic, swarm.emulator!)
    const put = (range: string, bytes: Buffer) =>
      fetch(direct, {
        method: 'PUT',
        redirect: 'manual',
        headers: { 'content-range': range, 'content-type': mediaType },
        body: new Uint8Array(bytes),
      })
    const half = file.length / 2
    const part = await put('bytes 0-' + (half - 1) + '/' + file.length, file.subarray(0, half))
    assert.equal(part.status, 308)
    // The local emulator closes uploads on a zero-byte probe. Resume
    // using the offset acknowledged by its previous 308 response.
    const committed = Number(part.headers.get('range')?.split('-')[1]) + 1
    assert.equal(committed, half)
    const finished = await put(
      'bytes ' + committed + '-' + (file.length - 1) + '/' + file.length,
      file.subarray(committed)
    )
    assert.isTrue(finished.ok)
    const complete = path + '/' + id + '/complete'
    const foreign = await f.request(complete, peer.token, {})
    foreign.assertStatus(404)
    const pointer = await f.request(complete, token, {})
    pointer.assertStatus(200)
    pointer.assertBody({ v: 1, artifact: id, ...input })
    const repeated = await f.request(complete, token, {})
    repeated.assertBody(pointer.body())
    const before = await f.request(path + '/' + id, peer.token)
    before.assertStatus(404)
    const other = await f.grant(peer.token, { slug: 'mosaic' })
    const contents = JSON.stringify(pointer.body())
    assert.isBelow(Buffer.byteLength(contents), 512)
    other.data.files['evidence.json'] = contents
    const denied = await f.admit(other.data)
    denied.assertStatus(422)
    const track = await f.grant(token)
    track.data.files['evidence.json'] = contents
    const forbidden = await f.admit(track.data)
    forbidden.assertStatus(422)
    const grant = await f.grant(token, { slug: 'mosaic' })
    grant.data.files['evidence.json'] = contents
    await f.publish(token, grant.data)
    const after = await f.request(path + '/' + id, peer.token)
    after.assertStatus(200)
    after.assertHeader('cache-control', 'no-store')
    const response = await fetch(after.body().url.replace(swarm.emulatorPublic, swarm.emulator!))
    assert.equal(digest(Buffer.from(await response.arrayBuffer())), input.sha256)
    await db.from('artifacts').update({ created_at: new Date(0) })
    const collect = await f.internal('/internal/reconcile', {})
    collect.assertStatus(200)
    const retained = await f.request(path + '/' + id, peer.token)
    retained.assertStatus(200)
    const row = await db.from('artifacts').where({ id }).first()
    const overwrite = await fetch(
      swarm.emulator +
        '/upload/storage/v1/b/' +
        swarm.bucket +
        '/o?uploadType=media&name=' +
        encodeURIComponent(row.object_key),
      { method: 'POST', body: new Uint8Array(file) }
    )
    assert.isTrue(overwrite.ok)
    const replaced = await f.request(path + '/' + id, token)
    replaced.assertStatus(409)
    replaced.assertBodyContains({ error: 'generation_changed' })
  })

  test('digest mismatches fail closed and abandoned reservations are collected after grace', async ({
    pilot: f,
    assert,
  }) => {
    const { token } = await f.user()
    const data = randomBytes(8192)
    const start = await f.request(path, token, {
      key: randomUUID(),
      sha256: '0'.repeat(64),
      size: data.length,
      mediaType,
    })
    const { url, id } = start.body()
    const uploaded = await fetch(url.replace(swarm.emulatorPublic, swarm.emulator!), {
      method: 'PUT',
      body: new Uint8Array(data),
    })
    assert.isTrue(uploaded.ok)
    const failed = await f.request(path + '/' + id + '/complete', token, {})
    failed.assertStatus(422)
    failed.assertBodyContains({ error: 'digest_mismatch' })
    const missing = await f.request(path + '/' + id, token)
    missing.assertStatus(404)
    await db.from('artifacts').update({ created_at: new Date(0) })
    const response = await f.internal('/internal/reconcile', {})
    response.assertStatus(200)
    const row = await db.from('artifacts').where({ id }).first()
    assert.equal(row.state, 'deleted')
  })

  test('large uploads wait for a bounded scheduled verification pass and count against quota', async ({
    pilot: f,
    assert,
  }) => {
    const { token } = await f.user()
    const data = Buffer.alloc(17 * 1024 * 1024, 27)
    const start = await f.request(path, token, {
      key: randomUUID(),
      sha256: digest(data),
      size: data.length,
      mediaType,
    })
    const { url, id } = start.body()
    const uploaded = await fetch(url.replace(swarm.emulatorPublic, swarm.emulator!), {
      method: 'PUT',
      body: new Uint8Array(data),
    })
    assert.isTrue(uploaded.ok)
    const complete = path + '/' + id + '/complete'
    const pending = await f.request(complete, token, {})
    pending.assertStatus(202)
    pending.assertBodyContains({ state: 'verifying' })
    const recovery = await f.internal('/internal/reconcile', {})
    recovery.assertStatus(200)
    const verified = await f.request(complete, token, {})
    verified.assertStatus(200)
    verified.assertBodyContains({ sha256: digest(data), size: data.length, artifact: id })
    const large = { sha256: digest('x'), size: 512 * 1024 * 1024, mediaType }
    const reservation = await f.request(path, token, { ...large, key: randomUUID() })
    reservation.assertStatus(200)
    const excess = await f.request(path, token, { ...large, key: randomUUID() })
    excess.assertStatus(429)
  })

  test('four active sessions fill the quota and concurrent collection refunds each byte once', async ({
    pilot: f,
    assert,
  }) => {
    const { token, owner } = await f.user()
    const input = { sha256: digest('a'), size: 1, mediaType }
    const replies = await Promise.all(
      Array.from({ length: 5 }, () => f.request(path, token, { ...input, key: randomUUID() }))
    )
    assert.lengthOf(
      replies.filter((r) => r.status() === 200),
      4
    )
    assert.lengthOf(
      replies.filter((r) => r.status() === 429),
      1
    )
    const totals = async () => {
      const row = await db.from('artifact_usage').where({ mission: 'mosaic', owner }).firstOrFail()
      const mission = await f.mission('mosaic')
      return [Number(row.bytes), Number(mission.artifactBytes)]
    }
    assert.deepEqual(await totals(), [4, 4])
    await db.from('artifacts').update({ created_at: new Date(0) })
    const runs = await Promise.all([
      f.internal('/internal/reconcile', {}),
      f.internal('/internal/reconcile', {}),
    ])
    for (const run of runs) run.assertStatus(200)
    assert.deepEqual(await totals(), [0, 0])
    const allowed = await f.request(path, token, { ...input, key: randomUUID() })
    allowed.assertStatus(200)
    assert.deepEqual(await totals(), [1, 1])
  })

  test('the verification worker checks only two pinned generations per pass and rejects a replaced source', async ({
    pilot: f,
    assert,
  }) => {
    const { token } = await f.user()
    const bytes = Buffer.alloc(17 * 1024 * 1024, 19)
    const input = { sha256: digest(bytes), size: bytes.length, mediaType }
    const ids = []
    for (let i = 0; i < 3; i++) {
      const reservation = await f.request(path, token, { ...input, key: randomUUID() })
      reservation.assertStatus(200)
      const { id, url } = reservation.body()
      ids.push(id)
      const put = await fetch(url.replace(swarm.emulatorPublic, swarm.emulator!), {
        method: 'PUT',
        body: new Uint8Array(bytes),
      })
      assert.isTrue(put.ok)
      const pending = await f.request(path + '/' + id + '/complete', token, {})
      pending.assertStatus(202)
    }
    const row = await db.from('artifacts').where('id', ids[0]).firstOrFail()
    const replace = await fetch(
      swarm.emulator +
        '/upload/storage/v1/b/' +
        swarm.bucket +
        '/o?uploadType=media&name=' +
        encodeURIComponent(row.staging),
      {
        method: 'POST',
        body: new Uint8Array(bytes),
      }
    )
    assert.isTrue(replace.ok)
    const first = await f.internal('/internal/reconcile', {})
    first.assertStatus(200)
    const mosaic = first.body().results.find((r: { mission: string }) => r.mission === 'mosaic')
    assert.deepEqual(mosaic.verification, { checked: 2, verified: 1 })
    const missing = await f.request(path + '/' + ids[0] + '/complete', token, {})
    missing.assertStatus(422)
    missing.assertBodyContains({ error: 'generation_changed' })
    const remaining = await db.from('artifacts').where({ state: 'verifying' })
    assert.lengthOf(remaining, 1)
    const next = await f.internal('/internal/reconcile', {})
    next.assertStatus(200)
    assert.lengthOf(await db.from('artifacts').where({ state: 'verified' }), 2)
  })

  test('two owners share a strict 10 GiB mission ceiling', async ({ pilot: f, assert }) => {
    const a = await f.user('alice')
    const b = await f.user('bob')
    const limit = 10 * 1024 ** 3
    await db
      .from('missions')
      .where('slug', 'mosaic')
      .update({ artifact_bytes: limit - 1 })
    const replies = await Promise.all(
      [a, b].map(({ token }) =>
        f.request(path, token, { key: randomUUID(), sha256: digest('a'), size: 1, mediaType })
      )
    )
    assert.sameMembers(
      replies.map((r) => r.status()),
      [200, 429]
    )
    const mosaic = await f.mission('mosaic')
    const tracklets = await f.mission()
    assert.equal(Number(mosaic.artifactBytes), limit)
    assert.equal(Number(tracklets.artifactBytes), 0)
    assert.lengthOf(await db.from('artifacts'), 1)
    assert.lengthOf(await db.from('artifact_usage'), 1)
  })

  test('collection skips a replaced generation while releasing unrelated reservations', async ({
    pilot: f,
    assert,
  }) => {
    const { token, owner } = await f.user()
    const bytes = Buffer.from('abc')
    const corrupt = await f.request(path, token, {
      key: randomUUID(),
      sha256: digest(bytes),
      size: bytes.length,
      mediaType,
    })
    const { url, id } = corrupt.body()
    const uploaded = await fetch(url.replace(swarm.emulatorPublic, swarm.emulator!), {
      method: 'PUT',
      body: new Uint8Array(bytes),
    })
    assert.isTrue(uploaded.ok)
    const verified = await f.request(path + '/' + id + '/complete', token, {})
    verified.assertStatus(200)
    const other = await f.request(path, token, {
      key: randomUUID(),
      sha256: digest('x'),
      size: 1,
      mediaType,
    })
    other.assertStatus(200)
    await db
      .from('artifacts')
      .where('id', id)
      .update({ created_at: new Date(0), generation: '1' })
    await db
      .from('artifacts')
      .where('id', other.body().id)
      .update({ created_at: new Date(1) })
    const failed = await f.internal('/internal/reconcile', {})
    failed.assertStatus(503)
    const retained = await db.from('artifacts').where({ id }).firstOrFail()
    assert.equal(retained.state, 'deleting')
    const removed = await db.from('artifacts').where('id', other.body().id).firstOrFail()
    assert.equal(removed.state, 'deleted')
    const partial = await f.mission('mosaic')
    assert.equal(Number(partial.artifactBytes), 3)
    const usage = await db.from('artifact_usage').where({ mission: 'mosaic', owner }).firstOrFail()
    assert.equal(Number(usage.bytes), 3)
    const retry = await f.internal('/internal/reconcile', {})
    retry.assertStatus(200)
    const retryState = await f.mission('mosaic')
    assert.equal(Number(retryState.artifactBytes), 3)
  })

  test('an inconsistent {ledger} balance rolls back the entire refund')
    .with([{ ledger: 'owner' }, { ledger: 'mission' }])
    .run(async ({ pilot: f, assert }, { ledger }) => {
      const { token, owner } = await f.user()
      const start = await f.request(path, token, {
        key: randomUUID(),
        sha256: digest('b'),
        size: 1,
        mediaType,
      })
      start.assertStatus(200)
      const id = start.body().id
      const balance = () => db.from('artifact_usage').where({ mission: 'mosaic', owner })
      const total = () => db.from('missions').where('slug', 'mosaic')
      if (ledger === 'owner') await balance().update({ bytes: 0 })
      else await total().update({ artifact_bytes: 0 })
      await db
        .from('artifacts')
        .where({ id })
        .update({ created_at: new Date(0) })
      const failed = await f.internal('/internal/reconcile', {})
      failed.assertStatus(503)
      const pending = await db.from('artifacts').where({ id }).firstOrFail()
      assert.equal(pending.state, 'deleting')
      const balances = async () => {
        const user = await balance().firstOrFail()
        const mission = await total().firstOrFail()
        return [Number(user.bytes), Number(mission.artifact_bytes)]
      }
      assert.deepEqual(await balances(), ledger === 'owner' ? [0, 1] : [1, 0])
      await balance().update({ bytes: 1 })
      await total().update({ artifact_bytes: 1 })
      await db
        .from('artifacts')
        .where({ id })
        .update({ retry_at: new Date(0) })
      const retry = await f.internal('/internal/reconcile', {})
      retry.assertStatus(200)
      assert.deepEqual(await balances(), [0, 0])
    })

  test('a restore refuses a published pointer with {reason}')
    .with([
      { reason: 'missing retention', error: 'Retention mismatch' },
      { reason: 'different metadata', error: 'Missing artifact' },
    ])
    .run(async ({ pilot: f, assert }, { error }) => {
      const { token } = await f.user()
      const bytes = Buffer.from('abc')
      const start = await f.request(path, token, {
        key: randomUUID(),
        sha256: digest(bytes),
        size: bytes.length,
        mediaType,
      })
      start.assertStatus(200)
      const { url, id } = start.body()
      const uploaded = await fetch(url.replace(swarm.emulatorPublic, swarm.emulator!), {
        method: 'PUT',
        body: new Uint8Array(bytes),
      })
      assert.isTrue(uploaded.ok)
      const pointer = await f.request(path + '/' + id + '/complete', token, {})
      pointer.assertStatus(200)
      const { data } = await f.grant(token, { slug: 'mosaic' })
      data.files['evidence.json'] = JSON.stringify(pointer.body())
      await f.publish(token, data)
      if (error === 'Retention mismatch')
        await db.from('contribution_artifacts').where('artifact', id).delete()
      else await db.from('artifacts').where({ id }).update({ size: 99 })
      const before = await db.from('mosaics')
      assert.lengthOf(before, 1)
      ace.ui.switchMode('raw')
      try {
        const repair = await ace.create(SwarmRestore, ['mosaic', '--apply'])
        await repair.exec()
        repair.assertFailed()
        assert.include(repair.error?.message ?? '', error)
      } finally {
        ace.ui.switchMode('normal')
      }
      assert.deepEqual(await db.from('mosaics'), before)
    })

  test('one sweep removes only the eight oldest unreferenced artifacts', async ({
    pilot: f,
    assert,
  }) => {
    const { token } = await f.user()
    const ids: string[] = []
    for (let i = 0; i < 9; i++) {
      const bytes = Buffer.from([i])
      const start = await f.request(path, token, {
        key: randomUUID(),
        sha256: digest(bytes),
        size: bytes.length,
        mediaType,
      })
      start.assertStatus(200)
      const { id, url } = start.body()
      const upload = await fetch(url.replace(swarm.emulatorPublic, swarm.emulator!), {
        method: 'PUT',
        body: new Uint8Array(bytes),
      })
      assert.isTrue(upload.ok)
      const verified = await f.request(path + '/' + id + '/complete', token, {})
      verified.assertStatus(200)
      // Insert newest first so a table scan cannot imitate the intended order.
      await db
        .from('artifacts')
        .where({ id })
        .update({ created_at: new Date(10000 - i * 1000) })
      ids.push(id)
    }
    const sweep = await f.internal('/internal/reconcile', {})
    sweep.assertStatus(200)
    assert.equal(
      sweep.body().results.find((r: { mission: string }) => r.mission === 'mosaic').collected,
      8
    )
    const newest = await f.request(path + '/' + ids[0], token)
    newest.assertStatus(200)
    for (const id of ids.slice(1)) {
      const removed = await f.request(path + '/' + id, token)
      removed.assertStatus(404)
    }
    const m = await f.mission('mosaic')
    assert.equal(Number(m.artifactBytes), 1)
  })
})
