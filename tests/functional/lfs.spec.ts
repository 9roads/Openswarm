import { test, timeTravel } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import ace from '@adonisjs/core/services/ace'
import swarm from '#config/swarm'
import { digest } from '#lib/protocol'
import ResearchTree from '#lib/research_tree'
import { api, root, mission, otherTrack, faint } from '#tests/helpers/research'
import { api as tracklets } from '#tests/helpers/pilot'
import LfsPilot, {
  batches,
  credentials,
  field,
  media,
  object,
  paths,
  pointer,
  transfers,
} from '#tests/helpers/lfs'
import SwarmRestore from '../../commands/swarm_restore.js'

test.group('Research LFS', (group) => {
  group.each.setup(async ({ context }) => {
    context.lfs = new LfsPilot(context.client)
    return context.lfs.isolated()
  })

  test('credentials reject {reason}')
    .with([
      { reason: 'a null upload transfer', operation: 'upload', transfer: null },
      { reason: 'an empty upload transfer', operation: 'upload', transfer: '' },
      { reason: 'an invalid transfer ID', operation: 'upload', transfer: 'not-an-id' },
      { reason: 'an extraneous download transfer', operation: 'download', transfer: null },
    ])
    .run(async ({ lfs: f }, { operation, transfer }) => {
      const { token } = await f.user()
      const rejected = await f.request(credentials, token, { operation, transfer })
      rejected.assertStatus(422)
    })

  test('completion rejects {reason} and leaves the manifest open')
    .with([
      { reason: 'a missing state', body: {} },
      { reason: 'an unknown state', body: { state: 'ready' } },
    ])
    .run(async ({ lfs: f, assert }, { body }) => {
      const { token } = await f.user()
      const r = await f.prepare(token)
      await f.expectStatus(f.finishTransfer(token, r.id, body), 422)
      const pending = await f.request(transfers + '/' + r.id, token)
      pending.assertStatus(200)
      assert.equal(pending.body().state, 'uploading')
      const row = await db.from('research_transfers').where({ id: r.id }).firstOrFail()
      assert.isNull(row.completed_at)
    })

  test('a reservation rejects {reason} before allocating storage')
    .with([
      { reason: 'a tip equal to its base', status: 422 },
      { reason: 'the seed as a new tip', status: 422 },
      { reason: 'a missing swarm record', status: 422 },
      { reason: 'a legacy mission', status: 404 },
    ])
    .run(async ({ lfs: f, assert }, { reason, status }) => {
      const { token } = await f.user()
      const base =
        reason === 'a tip equal to its base' || reason === 'the seed as a new tip'
          ? await f.propose(token)
          : root
      const { input } = await f.reservation(token, base, {}, undefined, paths)
      const before = await db.from('research_transfers').where({ mission })
      let endpoint = transfers
      switch (reason) {
        case 'a tip equal to its base':
          input.tip = input.base
          break
        case 'the seed as a new tip':
          input.tip = root
          break
        case 'a missing swarm record':
          input.files = { 'observation.json': '{}' }
          break
        case 'a legacy mission':
          endpoint = tracklets + '/transfers'
          break
      }
      await f.expectStatus(f.request(endpoint, token, input), status)
      assert.isEmpty(await db.from('artifacts'))
      assert.deepEqual(await db.from('research_transfers').where({ mission }), before)
    })

  test('admission derives its mission from the signed repository', async ({ lfs: f, assert }) => {
    const { token } = await f.user()
    const data = await f.prepareResearch(token)
    const scoped = { ...data, mission }
    await f.expectStatus(f.admit(scoped), 422)
    const before = await db.from('publications').where({ mission, id: data.push }).firstOrFail()
    assert.equal(before.state, 'requested')
    assert.isEmpty(await db.from('publication_files'))
  })

  test('the Batch API challenges malformed {name} credentials')
    .with([
      { name: 'non-Basic', value: 'Bearer nope' },
      { name: 'encoded', value: 'Basic !!!' },
    ])
    .run(async ({ lfs: f }, { value }) => {
      const response = await f.client
        .post(api + batches)
        .header('authorization', value)
        .json({ operation: 'download', objects: [object] })
      response.assertStatus(401)
      response.assertHeader('www-authenticate', 'Basic realm="OpenSwarm"')
      response.assertBody({ message: 'Authentication required' })
    })

  test('the Batch API rejects a valid grant under another username', async ({ lfs: f }) => {
    const { token } = await f.user()
    const grant = await f.credential(token)
    const input = { operation: 'download', objects: [object] }
    await f.expectStatus(f.batch(grant, input), 200)
    const response = await f.client
      .post(api + batches)
      .header('authorization', 'Basic ' + Buffer.from('other:' + grant).toString('base64'))
      .json(input)
    response.assertStatus(401)
    response.assertHeader('www-authenticate', 'Basic realm="OpenSwarm"')
  })

  test('the original API token stays valid after the Basic grant expires', async ({ lfs: f }) => {
    const { token } = await f.user()
    const grant = await f.credential(token)
    const input = { operation: 'download', objects: [object] }
    await f.expectStatus(f.batch(grant, input), 200)
    timeTravel('6 minutes')
    await f.expectStatus(f.request(api, token), 200)
    const expired = await f.batch(grant, input)
    expired.assertStatus(401)
    expired.assertHeader('www-authenticate', 'Basic realm="OpenSwarm"')
  })

  test('suspending a reader revokes their download grant', async ({ lfs: f }) => {
    const { token } = await f.user('reader')
    const mod = await f.user('mod', true)
    const grant = await f.credential(token)
    const input = { operation: 'download', objects: [object] }
    await f.expectStatus(f.batch(grant, input), 200)
    await f.moderate(mod.token, 'suspend', { handle: 'reader' })
    await f.expectStatus(f.batch(grant, input), 403)
  })

  test('the Batch API refuses {reason} without echoing private input')
    .with([
      { reason: 'unsupported transfer adapters', change: { transfers: ['custom'] } },
      { reason: 'an unsupported digest', change: { hash_algo: 'sha1' } },
      { reason: 'two duplicate requests', change: { objects: [object, object] } },
      {
        reason: 'five distinct objects',
        change: {
          objects: Array.from({ length: 5 }, (_, i) => ({ oid: digest(String(i)), size: 1 })),
        },
      },
      { reason: 'an empty object', change: { objects: [{ ...object, size: 0 }] } },
      { reason: 'unsupported media', change: {}, unsupported: true },
    ])
    .run(async ({ lfs: f, assert }, { change, unsupported }) => {
      const { token } = await f.user()
      const grant = await f.credential(token)
      const request = f.batch(grant, { operation: 'download', objects: [object], ...change })
      if (unsupported) request.header('content-type', 'application/vnd.other+json')
      const res = await request
      res.assertStatus(unsupported ? 415 : 422)
      res.assertHeader('cache-control', 'no-store')
      res.assertBody({ message: 'LFS request refused' })
      assert.include(res.header('content-type'), media)
    })

  test('even a second device of the same owner cannot use the transfer', async ({ lfs: f }) => {
    const author = await f.user()
    const sibling = await f.token(author.owner)
    const r = await f.prepare(author.token)
    await f.expectStatus(f.request(transfers + '/' + r.id, sibling.token), 404)
    await f.expectStatus(
      f.request(credentials, sibling.token, { operation: 'upload', transfer: r.id }),
      404
    )
    await f.expectStatus(f.finishTransfer(sibling.token, r.id), 404)
  })

  test('a lease that is {state} cannot start verification or refresh upload actions')
    .with([{ state: 'released' }, { state: 'expired' }])
    .run(async ({ lfs: f, assert }, { state }) => {
      const { token } = await f.user()
      const r = await f.prepare(token)
      const grant = await f.credential(token, r.id)
      await f.upload(token, r.id)
      const { attempt, generation } = r.push
      if (state === 'released')
        await f.expectStatus(
          f.request(api + '/attempts/' + attempt + '/release', token, { generation }),
          200
        )
      else
        await db
          .from('attempts')
          .where({ mission, id: attempt })
          .update({ expires_at: new Date(0) })
      await f.expectStatus(f.batch(grant, { operation: 'upload', objects: [object] }), 409)
      const rejected = await r.complete()
      rejected.assertStatus(409)
      rejected.assertBodyContains({ error: 'lease_lost' })
      const row = await db.from('artifacts').where({ mission }).firstOrFail()
      assert.equal(row.state, 'pending')
      assert.isNull(row.staging_generation)
      const fallback = await f.request(api + '/artifacts/' + row.id + '/complete', token, {})
      fallback.assertStatus(403)
      fallback.assertBodyContains({ error: 'artifacts_disabled' })
    })

  test('an attempt released while reading staging metadata cannot claim verification work', async ({
    lfs: f,
    assert,
  }) => {
    const { token } = await f.user()
    const r = await f.prepare(token)
    await f.upload(token, r.id)
    const { attempt, generation } = r.push
    await f.duringMetadataRead(
      async () => {
        await f.expectStatus(
          f.request(api + '/attempts/' + attempt + '/release', token, { generation }),
          200
        )
      },
      async () => {
        const rejected = await r.complete()
        rejected.assertStatus(409)
        rejected.assertBodyContains({ error: 'lease_lost' })
      }
    )
    const row = await db.from('artifacts').where({ mission }).firstOrFail()
    assert.include(row, { state: 'pending', staging_generation: null, generation: null })
    const protectedFile = await f.storage(row.object_key)
    assert.equal(protectedFile.status, 404)
  })

  test('a new object requires available bytes but an explicitly cited visible copy does not', async ({
    lfs: f,
    assert,
  }) => {
    const { token } = await f.user()
    const peer = await f.user('peer')
    const r = await f.reservation(token, root, {}, undefined, paths)
    const refused = await f.request(transfers, token, { ...r.input, available: [] })
    refused.assertStatus(422)
    refused.assertBodyContains({ error: 'missing_local_lfs_bytes' })
    assert.isEmpty(await db.from('artifacts'))
    assert.isEmpty(await db.from('research_transfers'))
    const ready = await f.request(transfers, token, r.input)
    ready.assertStatus(200)
    const origin = await f.publishFiles(token)
    const linked = await f.reservation(
      peer.token,
      root,
      {
        links: [
          { target: origin, relation: 'uses_data', why: 'Reuse the published observations.' },
        ],
      },
      undefined,
      paths
    )
    const reuse = await f.request(transfers, peer.token, { ...linked.input, available: [] })
    reuse.assertStatus(200)
    assert.isEmpty(reuse.body().missing)
    assert.lengthOf(await db.from('artifacts'), 1)
  })

  test('a reservation rejects duplicate {reason}')
    .with([{ reason: 'paths' }, { reason: 'available hashes' }])
    .run(async ({ lfs: f, assert }, { reason }) => {
      const { token } = await f.user()
      const { input } = await f.reservation(token, root, {}, undefined, paths)
      if (reason === 'paths') input.manifest.push(input.manifest[0])
      else input.available.push(object.oid)
      const response = await f.request(transfers, token, input)
      response.assertStatus(422)
      assert.equal(response.body().errors[0].rule, 'distinct')
      assert.isEmpty(await db.from('research_transfers'))
    })

  test('pausing after {point} blocks new file publications')
    .with([{ point: 'completion' }, { point: 'ticket issuance' }])
    .run(async ({ lfs: f, assert }, { point }) => {
      const { token } = await f.user()
      const r = await f.prepare(token)
      await f.upload(token, r.id)
      await f.expectStatus(r.complete(), 200)
      const admission = point === 'ticket issuance' ? await r.ready() : undefined
      const previous = swarm.lfsWrites
      try {
        swarm.lfsWrites = false
        const descriptor = await f.request(api, token)
        const legacy = await f.request(tracklets, token)
        assert.isFalse(descriptor.body().lfsWrites)
        assert.notProperty(legacy.body(), 'lfsWrites')
        const refused = await (admission ? f.admit(admission) : r.ticket())
        refused.assertStatus(403)
        refused.assertBodyContains({ error: 'lfs_writes_paused' })
        assert.isEmpty(await db.from('publication_files'))
      } finally {
        swarm.lfsWrites = previous
      }
    })

  test('a manifest charges the sum of unique objects across several paths', async ({
    lfs: f,
    assert,
  }) => {
    const author = await f.user()
    const bytes = Buffer.from('different')
    const second = { oid: digest(bytes), size: bytes.length }
    const r = await f.prepare(author.token, root, { ...paths, 'data/new': pointer(second) })
    assert.sameMembers(r.missing, [object.oid, second.oid])
    const grant = await f.credential(author.token, r.id)
    const actions = await f.actions(grant, 'upload', [object, second])
    await Promise.all([f.put(actions[0].actions.upload), f.put(actions[1].actions.upload, bytes)])
    await f.publish(author.token, await r.ready())
    const ledger = await db
      .from('artifact_usage')
      .where({ mission, owner: author.owner })
      .firstOrFail()
    assert.equal(Number(ledger.bytes), object.size + second.size)
    assert.lengthOf(await db.from('publication_files').whereNotNull('artifact'), 3)
  })

  test('a corrupt file blocks only its own verification in a multi-file transfer', async ({
    lfs: f,
    assert,
  }) => {
    const { token } = await f.user()
    const bytes = Buffer.from('different')
    const second = { oid: digest(bytes), size: bytes.length }
    const r = await f.prepare(token, root, { ...paths, 'data/new': pointer(second) })
    const grant = await f.credential(token, r.id)
    const actions = await f.actions(grant, 'upload', [object, second])
    await f.put(actions[0].actions.upload)
    await f.put(actions[1].actions.upload, Buffer.alloc(bytes.length))
    const result = await r.complete()
    result.assertStatus(422)
    result.assertBodyContains({ error: 'digest_mismatch' })
    const rows = await db.from('artifacts').where({ mission })
    const good = rows.find((row) => row.sha256 === object.oid)
    const bad = rows.find((row) => row.sha256 === second.oid)
    assert.equal(good.state, 'verified')
    assert.isString(good.generation)
    assert.include(bad, { state: 'failed', error: 'digest_mismatch', generation: null })
    await f.expectStatus(r.ticket(), 422)
    assert.isEmpty(await db.from('publication_files'))
  })

  test('Basic grants are scoped to their mission, operation, transfer and original credentials', async ({
    lfs: f,
    assert,
  }) => {
    const author = await f.user()
    const { token } = author
    const download = { operation: 'download', objects: [object] }
    const challenge = await f.client.post(api + batches).json(download)
    challenge.assertStatus(401)
    challenge.assertHeader('www-authenticate', 'Basic realm="OpenSwarm"')
    challenge.assertBody({ message: 'Authentication required' })
    assert.include(challenge.header('content-type'), media)
    await f.expectStatus(f.request(credentials, token, { operation: 'upload' }), 422)
    await f.expectStatus(
      f.request(tracklets + '/lfs/credentials', token, { operation: 'download' }),
      404
    )
    const grant = await f.credential(token)
    await f.expectStatus(f.request(api + '/explore', grant), 401)
    await f.expectStatus(f.batch(token, download), 401)
    await f.expectStatus(f.batch(grant, download, tracklets), 401)
    await f.expectStatus(f.batch(grant, { ...download, operation: 'upload' }), 403)
    const [missing] = await f.actions(grant, 'download')
    assert.deepEqual(missing, { ...object, error: { code: 404, message: 'Object unavailable' } })
    const prepared = await f.prepare(token)
    const second = await f.user('peer')
    await f.expectStatus(f.request(transfers + '/' + prepared.id, second.token), 404)
    await f.expectStatus(
      f.request(credentials, second.token, { operation: 'upload', transfer: prepared.id }),
      404
    )
    const upload = await f.credential(token, prepared.id)
    await f.expectStatus(f.batch(upload, download), 403)
    const [unavailable] = await f.actions(upload, 'upload', [
      { ...object, oid: digest('unauthorized') },
    ])
    assert.deepEqual(unavailable.error, missing.error)
    await db
      .from('auth_access_tokens')
      .where({ name: author.agent })
      .update({ expires_at: new Date(0) })
    await f.expectStatus(f.batch(grant, download), 401)
    const fresh = await f.token(author.owner)
    const another = await f.credential(fresh.token)
    await db.from('agents').where({ id: fresh.agent }).update({ revoked_at: new Date() })
    await f.expectStatus(f.batch(another, download), 401)
  })

  test('transfer retries, completed checks and full snapshot equality gate admission and receipt visibility', async ({
    lfs: f,
    assert,
  }) => {
    const { token } = await f.user()
    const peer = await f.user('peer')
    const r = await f.prepare(token)
    assert.deepEqual(r.missing, [object.oid])
    await f.expectStatus(r.ticket(), 422)
    await f.expectStatus(r.complete(), 409)
    const repeated = await f.request(transfers, token, r.input)
    assert.equal(repeated.body().id, r.id)
    await f.expectStatus(
      f.request(transfers, token, { ...r.input, tip: digest('changed').slice(0, 40) }),
      409
    )
    const grant = await f.credential(token, r.id)
    const [entry] = await f.actions(grant, 'upload')
    assert.isTrue(entry.authenticated)
    assert.deepEqual(entry.actions.upload.header, {
      'x-goog-content-length-range': field.length + ',' + field.length,
      'x-goog-if-generation-match': '0',
    })
    assert.isAtMost(entry.actions.upload.expires_in, 300)
    await f.put(entry.actions.upload)
    assert.deepEqual(await f.actions(grant, 'upload'), [object])
    await f.expectStatus(r.ticket(), 422)
    const data = await r.ready()
    await f.expectStatus(r.complete(), 200)
    await f.expectStatus(f.batch(grant, { operation: 'upload', objects: [object] }), 409)
    const reader = await f.credential(peer.token)
    const get = async () => {
      const [item] = await f.actions(reader, 'download')
      return item
    }
    assert.deepInclude(await get(), { error: { code: 404, message: 'Object unavailable' } })
    const manifest = data.manifest!.map((e) =>
      e.path === 'research/detect.py' ? ResearchTree.describe(e.path, Buffer.from('altered')) : e
    )
    await f.expectStatus(f.admit({ ...data, manifest }), 422)
    await f.expectStatus(f.admit({ ...data, filePolicy: undefined }), 422)
    await f.expectStatus(f.admit({ ...data, manifest: undefined }), 422)
    await f.expectStatus(f.admit(data), 200)
    assert.deepInclude(await get(), { error: { code: 404, message: 'Object unavailable' } })
    const pins = await db.from('publication_files').whereNotNull('artifact')
    assert.lengthOf(pins, 2)
    assert.equal(pins[0].artifact, pins[1].artifact)
    await f.expectStatus(f.request(api + '/artifacts/' + pins[0].artifact, token), 403)
    const receipt = await f.publish(token, data)
    assert.equal(receipt.state, 'published')
    const item = await get()
    assert.isTrue(item.authenticated)
    const url = item.actions.download.href
    assert.equal(new URL(url).searchParams.get('generation'), pins[0].generation)
    const response = await fetch(url.replace(swarm.emulatorPublic, swarm.emulator!))
    assert.equal(digest(Buffer.from(await response.arrayBuffer())), object.oid)
    const detail = await f.detail(peer.token, data.tip)
    assert.include(detail.checkout, data.tip)
    assert.deepInclude(
      detail.files.find((x: { path: string }) => x.path === 'data/field'),
      {
        storage: 'lfs',
        bytes: object.size,
        sha256: object.oid,
        command: 'git lfs pull --include="data/field"',
      }
    )
    const [wrongSize] = await f.actions(reader, 'download', [{ ...object, size: object.size + 1 }])
    assert.deepEqual(wrongSize.error, { code: 404, message: 'Object unavailable' })
  })

  test('admission retry refuses to overwrite a {reason} pin')
    .with([{ reason: 'missing' }, { reason: 'changed' }])
    .run(async ({ lfs: f, assert }, { reason }) => {
      const { token } = await f.user()
      const r = await f.prepare(token)
      await f.upload(token, r.id)
      const data = await r.ready()
      await f.expectStatus(f.admit(data), 200)
      const pin = db
        .from('publication_files')
        .where({ mission, push: data.push, path: 'data/field' })
      if (reason === 'missing') await pin.delete()
      else await pin.update({ generation: '1' })
      const stored = () =>
        db.from('publication_files').where({ mission, push: data.push }).orderBy('path')
      const before = await stored()
      const retry = await f.admit(data)
      retry.assertStatus(409)
      retry.assertBodyContains({ error: 'retention_mismatch' })
      assert.deepEqual(await stored(), before)
      const receipt = await db.from('publications').where({ mission, id: data.push }).firstOrFail()
      assert.equal(receipt.state, 'admitted')
      assert.isNull(receipt.receipt)
    })

  test('inheritance stops at 256 references and a direct citation still works', async ({
    lfs: f,
    assert,
  }) => {
    const { token } = await f.user()
    const original = await f.publishFiles(token)
    const descendants = await f.inheritors(original, 256)
    const peer = await f.user('peer')
    const edge = await f.prepare(peer.token, descendants[254], paths, {}, [])
    assert.isEmpty(edge.missing)
    const deep = await f.reservation(peer.token, descendants[255], {}, undefined, paths)
    const rejected = await f.request(transfers, peer.token, { ...deep.input, available: [] })
    rejected.assertStatus(422)
    rejected.assertBodyContains({ error: 'missing_local_lfs_bytes' })
    const explicit = await f.prepare(
      peer.token,
      descendants[255],
      paths,
      {
        links: [
          { target: original, relation: 'uses_data', why: 'Read the original field directly.' },
        ],
      },
      []
    )
    assert.isEmpty(explicit.missing)
    const row = await db
      .from('transfer_objects')
      .where({ mission, transfer: explicit.id })
      .firstOrFail()
    assert.equal(row.source, original)
    assert.lengthOf(await db.from('artifacts').where({ mission }), 1)
  })

  test('inherited files retain the uploader, require a visible source and follow moderation through children', async ({
    lfs: f,
    assert,
  }) => {
    const author = await f.user('origin')
    const peer = await f.user('peer')
    const moderator = await f.user('moderator', true)
    const source = await f.prepare(author.token)
    await f.upload(author.token, source.id)
    const first = await source.ready()
    await f.publish(author.token, first)
    const child = await f.prepare(peer.token, first.tip)
    assert.isEmpty(child.missing)
    await f.publish(peer.token, await child.ready())
    const cite = {
      target: child.data.tip,
      relation: 'uses_data' as const,
      why: 'Use the two observations.',
    }
    const other = await f.prepare(peer.token, root, paths, { links: [cite] })
    assert.isEmpty(other.missing)
    const pending = await other.ready()
    const hidden = await f.prepare(peer.token)
    assert.deepEqual(hidden.missing, [object.oid])
    const [original, privateCopy] = await db.from('artifacts').orderBy('created_at')
    assert.equal(original.owner, author.owner)
    assert.equal(privateCopy.owner, peer.owner)
    assert.notEqual(privateCopy.id, original.id)
    const inherited = await db
      .from('publication_files')
      .where({ mission, push: child.data.push })
      .whereNotNull('artifact')
    assert.lengthOf(inherited, 2)
    for (const row of inherited) {
      assert.equal(row.artifact, original.id)
      assert.equal(row.source, first.tip)
      assert.equal(row.generation, original.generation)
    }
    const reader = await f.credential(peer.token)
    const get = async () => {
      const [item] = await f.actions(reader, 'download')
      return item
    }
    const moderate = async (action: string, target: object) => {
      const reply = await f.request(api + '/moderations', moderator.token, {
        action,
        ...target,
        reason: 'Test file access',
      })
      reply.assertStatus(200)
    }
    const denial = { code: 404, message: 'Object unavailable' }
    await moderate('restrict', { oid: first.tip })
    assert.deepInclude(await get(), { error: denial })
    await f.expectStatus(f.admit(pending), 422)
    await moderate('restore', { oid: first.tip })
    assert.include(await get(), { authenticated: true })
    // Admission succeeded but Git never created the ref. A retry still
    // needs every original source to be available.
    await f.expectStatus(f.admit(pending), 200)
    const pinned = () =>
      db.from('publication_files').where({ mission, push: pending.push }).orderBy('path')
    const before = await pinned()
    await moderate('suspend', { handle: 'origin' })
    assert.deepInclude(await get(), { error: denial })
    await f.expectStatus(f.admit(pending), 422)
    assert.deepEqual(await pinned(), before)
    await moderate('reinstate', { handle: 'origin' })
    await f.publish(peer.token, pending)
    assert.include(await get(), { authenticated: true })
    const old = swarm.lfsWrites
    try {
      swarm.lfsWrites = false
      assert.include(await get(), { authenticated: true })
      await f.expectStatus(f.request(transfers, peer.token, hidden.input), 403)
      await f.expectStatus(
        f.request(credentials, peer.token, { operation: 'upload', transfer: hidden.id }),
        403
      )
      await f.contribute(author.token, root, {
        summary: 'Text work continues during an upload pause.',
      })
    } finally {
      swarm.lfsWrites = old
    }
  })

  test('a reproduction rejects {reason}')
    .with([
      { reason: 'a changed script', tree: { ...paths, 'research/detect.py': '# other method' } },
      {
        reason: 'missing data paths',
        tree: { 'data/field': pointer(object), 'research/detect.py': paths['research/detect.py'] },
      },
    ])
    .run(async ({ lfs: f }, { tree }) => {
      const { token } = await f.user()
      const peer = await f.user('peer')
      const tip = await f.publishFiles(token)
      const other = await f.prepare(peer.token, tip, tree, {
        kind: 'verification',
        links: [{ target: tip, relation: 'verifies', why: 'Identical inputs.' }],
      })
      const rejected = await f.admit(await other.ready())
      rejected.assertStatus(422)
      rejected.assertBodyContains({ error: 'verification_mismatch' })
    })

  test('a peer can reproduce the original inputs without local data', async ({
    lfs: f,
    assert,
  }) => {
    const author = await f.user()
    const { token } = await f.user('peer')
    const tip = await f.publishFiles(author.token)
    const r = await f.prepare(
      token,
      tip,
      paths,
      {
        kind: 'verification',
        links: [{ target: tip, relation: 'verifies', why: 'Matched the files.' }],
      },
      []
    )
    assert.isEmpty(r.missing)
    await f.publish(token, await r.ready())
    const detail = await f.detail(token, tip)
    assert.equal(detail.research.checks, 1)
  })

  test('concurrent uploads reserve once per owner, cap pending files and refund abandoned transfers once', async ({
    lfs: f,
    assert,
  }) => {
    const author = await f.user()
    const peer = await f.user('peer')
    const [one, two, three] = await Promise.all([
      f.prepare(author.token),
      f.prepare(author.token),
      f.prepare(peer.token),
    ])
    assert.sameMembers(one.missing, two.missing)
    assert.sameMembers(two.missing, three.missing)
    const usage = async () => {
      const row = await db.from('missions').where({ slug: mission }).firstOrFail()
      return Number(row.artifact_bytes)
    }
    assert.equal(await usage(), object.size * 2)
    assert.lengthOf(await db.from('artifacts'), 2)
    const extra = Object.fromEntries(
      Array.from({ length: 4 }, (_, i) => [
        'data/other' + i,
        pointer({ oid: digest(String(i)), size: 1 }),
      ])
    )
    const r = await f.reservation(author.token, root, {}, undefined, extra)
    await f.expectStatus(f.request(transfers, author.token, r.input), 429)
    assert.equal(await usage(), object.size * 2)
    await f.upload(author.token, one.id)
    const shared = await f.request(transfers + '/' + two.id, author.token)
    shared.assertHeader('cache-control', 'no-store')
    assert.isEmpty(shared.body().missing)
    const data = await one.ready()
    await f.expectStatus(f.admit(data), 200)
    await f.upload(peer.token, three.id)
    await db.from('artifacts').update({ created_at: new Date(0) })
    const collect = async () => {
      await f.expectStatus(f.internal('/internal/reconcile', {}), 200)
    }
    await collect()
    assert.equal(await usage(), object.size * 2)
    await db.from('research_transfers').update({ expires_at: new Date(0) })
    await f.expectStatus(f.request(transfers + '/' + three.id, peer.token), 404)
    await collect()
    assert.equal(await usage(), object.size * 2)
    await db.from('artifacts').update({ upload_until: new Date(0), retry_at: new Date(0) })
    await Promise.all([collect(), collect()])
    assert.equal(await usage(), object.size)
    const retained = await db.from('artifacts').where({ owner: author.owner }).first()
    assert.equal(retained.state, 'verified')
    assert.isNull(retained.upload_until)
    const abandoned = await db.from('artifacts').where({ owner: peer.owner }).first()
    assert.equal(abandoned.state, 'deleted')
    const refunded = await db.from('artifact_usage').where({ owner: peer.owner }).firstOrFail()
    assert.equal(Number(refunded.bytes), 0)
    await db.from('publications').where({ id: data.push }).update({ state: 'held' })
    await collect()
    assert.equal(await usage(), object.size)
  })

  test('a bad upload returns {reason} and permits a fresh reservation')
    .with([
      { bytes: 'x', reason: 'wrong_artifact_size' },
      { bytes: 'field-18', reason: 'digest_mismatch' },
    ])
    .run(async ({ lfs: f, assert }, { bytes, reason }) => {
      const { token } = await f.user()
      const r = await f.prepare(token, root, { 'data/sample': pointer(object) })
      await f.upload(token, r.id, Buffer.from(bytes))
      const error = await r.complete()
      error.assertStatus(422)
      assert.equal(error.body().error, reason)
      await f.expectStatus(r.ticket(), 422)
      assert.isEmpty(await db.from('publications'))
      assert.lengthOf(await db.from('artifacts').where({ state: 'failed' }), 1)
      const retry = await f.prepare(token)
      await f.upload(token, retry.id)
      await f.publish(token, await retry.ready())
    })

  test('a live reservation keeps staged bytes after the upload grace expires', async ({
    lfs: f,
    assert,
  }) => {
    const { token } = await f.user()
    const r = await f.prepare(token)
    await f.upload(token, r.id)
    const [row] = await db
      .from('artifacts')
      .where({ mission })
      .update({ created_at: new Date(0), upload_until: new Date(0) })
      .returning('*')
    await f.expectStatus(f.internal('/internal/reconcile', {}), 200)
    const stored = await f.storage(row.staging)
    assert.equal(stored.status, 200)
    await f.publish(token, await r.ready())
  })

  test('cleanup {expected} a {condition} staging generation')
    .with([
      { condition: 'current', expected: 'deletes' },
      { condition: 'replacement', expected: 'preserves' },
    ])
    .run(async ({ lfs: f, assert }, { condition }) => {
      const { token } = await f.user()
      await f.publishFiles(token)
      const row = await db.from('artifacts').where({ mission }).firstOrFail()
      await f.expectStatus(f.internal('/internal/reconcile', {}), 200)
      const active = await f.storage(row.staging)
      assert.equal(active.status, 200)
      if (condition === 'replacement') {
        const replaced = await f.replace(row.staging, Buffer.from('updated!'))
        assert.isTrue(replaced.ok)
      }
      await db
        .from('artifacts')
        .where({ mission })
        .update({ upload_until: new Date(0), retry_at: new Date(0) })
      await f.expectStatus(f.internal('/internal/reconcile', {}), 200)
      const stored = await f.storage(row.staging)
      assert.equal(stored.status, condition === 'current' ? 404 : 200)
      const protectedFile = await f.storage(row.object_key)
      assert.equal(protectedFile.status, 200)
    })

  test('scheduled verification gates publication and download of large objects', async ({
    lfs: f,
    assert,
  }) => {
    const { token } = await f.user()
    const bytes = Buffer.alloc(16 * 1024 * 1024 + 1, 19)
    const large = { oid: digest(bytes), size: bytes.length }
    const r = await f.prepare(token, root, { 'data/large': pointer(large) })
    await f.upload(token, r.id, bytes, large)
    const pending = await r.complete()
    pending.assertStatus(202)
    pending.assertHeader('cache-control', 'no-store')
    assert.equal(pending.body().state, 'verifying')
    await f.expectStatus(r.ticket(), 422)
    await f.expectStatus(f.internal('/internal/reconcile', {}), 200)
    await f.publish(token, await r.ready())
    const reader = await f.credential(token)
    const [ready] = await f.actions(reader, 'download', [large])
    const res = await fetch(
      ready.actions.download.href.replace(swarm.emulatorPublic, swarm.emulator!)
    )
    assert.isTrue(res.ok)
    assert.equal(digest(Buffer.from(await res.arrayBuffer())), large.oid)
    assert.lengthOf(await db.from('publication_files'), 3)
  })

  test('a replaced generation blocks new downloads even if the bytes match', async ({
    lfs: f,
    assert,
  }) => {
    const { token } = await f.user()
    await f.publishFiles(token)
    const reader = await f.credential(token)
    const [available] = await f.actions(reader, 'download')
    assert.isTrue(available.authenticated)
    const row = await db.from('artifacts').where({ mission }).firstOrFail()
    const overwrite = await f.replace(row.object_key, field)
    assert.isTrue(overwrite.ok)
    const [missing] = await f.actions(reader, 'download')
    assert.equal(missing.error.code, 404)
  })
})

test.group('Research restore', (group) => {
  group.each.setup(async ({ context }) => {
    context.lfs = new LfsPilot(context.client)
    return context.lfs.isolated()
  })
  group.each.setup(() => {
    ace.ui.switchMode('raw')
    return () => ace.ui.switchMode('normal')
  })

  test('rebuilds missing branch assignments and edges without changing independent evidence or pins', async ({
    lfs: f,
    assert,
  }) => {
    const author = await f.user()
    const peer = await f.user('peer')
    const h = await f.propose(author.token)
    const r = await f.prepare(author.token, h, paths, {
      links: [{ target: h, relation: 'tests', why: 'Test this prediction.' }],
    })
    await f.upload(author.token, r.id)
    await f.publish(author.token, await r.ready())
    const tip = r.data.tip
    const copy = await f.prepare(peer.token, tip, paths, {
      kind: 'verification',
      links: [{ target: tip, relation: 'verifies', why: 'Use identical inputs.' }],
    })
    await f.publish(peer.token, await copy.ready())
    const pins = () => db.from('publication_files').where({ mission }).orderBy(['push', 'path'])
    const before = await pins()
    const detail = await f.detail(peer.token, tip)
    await db.from('edges').where({ mission }).delete()
    await db.from('contributions').where({ mission }).update({ branch: null })
    const repair = await ace.create(SwarmRestore, [mission, '--apply'])
    await repair.exec()
    repair.assertSucceeded()
    assert.deepEqual(await pins(), before)
    assert.deepEqual(await f.detail(peer.token, tip), detail)
    const dry = await ace.create(SwarmRestore, [mission])
    await dry.exec()
    dry.assertSucceeded()
  })

  test('restore recovers the progress index from pinned verdicts and ignores temporary preferences', async ({
    lfs: f,
    assert,
  }) => {
    const { token } = await f.user()
    const source = await f.contribute(token, root, {}, otherTrack)
    const matches = () => db.from('neptune_matches').where({ mission })
    await matches().update({ preferred: false })
    const clean = await ace.create(SwarmRestore, [mission])
    await clean.exec()
    clean.assertSucceeded()
    await matches().delete()
    const repair = await ace.create(SwarmRestore, [mission, '--apply'])
    await repair.exec()
    repair.assertSucceeded()
    const restored = await matches().firstOrFail()
    assert.include(restored, { oid: source, object_id: faint.id, source: null })
    const board = await f.board(token)
    assert.equal(board.research.progress.objects[0].source, source)
  })

  test('rejects an oversized Git snapshot before restoring records', async ({ lfs: f, assert }) => {
    const { token } = await f.user()
    const tip = await f.publishFiles(token)
    f.repo.snapshots.get('test/neptune/' + tip)!.commit = 'x'.repeat(16385)
    const before = await db.from('contributions').where({ mission, oid: tip }).firstOrFail()
    const repair = await ace.create(SwarmRestore, [mission, '--apply'])
    await repair.exec()
    repair.assertFailed()
    assert.equal(repair.error?.message, 'Validation failure')
    assert.deepEqual(
      await db.from('contributions').where({ mission, oid: tip }).firstOrFail(),
      before
    )
  })

  test('refuses to rebuild with {caseName}')
    .with([
      { caseName: 'an incomplete transfer', reason: 'Transfer mismatch' },
      { caseName: 'a lost retention row', reason: 'Transfer mismatch' },
      { caseName: 'different file contents', reason: 'File retention mismatch' },
      { caseName: 'false source provenance', reason: 'File retention mismatch' },
      { caseName: 'a changed pin', reason: 'Missing pinned research object' },
      { caseName: 'an overwritten object', reason: 'generation_changed' },
    ])
    .run(async ({ lfs: f, assert }, { caseName, reason }) => {
      const { token } = await f.user()
      await f.publishFiles(token)
      const row = db.from('publication_files').where({ mission, path: 'data/field' })
      switch (caseName) {
        case 'an incomplete transfer':
          await db.from('research_transfers').where({ mission }).update({ completed_at: null })
          break
        case 'a lost retention row':
          await row.delete()
          break
        case 'different file contents':
          await row.update({ sha256: digest('replacement') })
          break
        case 'false source provenance':
          await row.update({ source: root })
          break
        case 'a changed pin':
          await row.update({ generation: '1' })
          break
        case 'an overwritten object': {
          const artifact = await db.from('artifacts').where({ mission }).firstOrFail()
          const replaced = await f.replace(artifact.object_key, Buffer.from('updated!'))
          assert.isTrue(replaced.ok)
          break
        }
      }
      const before = await db.from('publication_files').where({ mission }).orderBy('path')
      const repair = await ace.create(SwarmRestore, [mission, '--apply'])
      await repair.exec()
      repair.assertFailed()
      assert.include(repair.error?.message ?? '', reason)
      assert.deepEqual(
        await db.from('publication_files').where({ mission }).orderBy('path'),
        before
      )
    })
})
