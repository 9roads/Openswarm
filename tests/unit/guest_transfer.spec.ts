import { test } from '@japa/runner'
import { randomUUID } from 'node:crypto'
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { digest } from '#lib/protocol'
import { attributes } from '#lib/research_tree'
import { media, pointer } from '#tests/helpers/lfs'
import ParticipantFixture from '#tests/helpers/participant_fixture'
import { ArtifactClient } from '../../cli/artifacts.js'
import { RequestError } from '../../cli/client.js'
import { Git } from '../../cli/git.js'
import { OutcomeUnknown } from '../../cli/guest.js'
import LfsClient from '../../cli/lfs.js'
import { StorageTarget } from '../../cli/transfer.js'
import { State, uuid } from '../../cli/workspace.js'

test.group('Artifact reservation recovery', () => {
  const add = ['artifact', 'add', 'scratch/sample']

  test('an uploaded object survives {code} at completion and retries the same ID')
    .with([
      { status: 404, code: 'request_failed' },
      { status: 404, code: 'unknown_mission' },
      { status: 409, code: 'artifact_changed' },
      { status: 409, code: 'missing_generation' },
      { status: 409, code: 'generation_changed' },
      { status: 422, code: 'request_failed' },
    ])
    .run(async ({ assert, cleanup }, { status, code }) => {
      const f = new ParticipantFixture(cleanup)
      const uploaded = f.uploadedArtifact()
      f.post(uploaded.complete, {}, () => {
        throw new RequestError(status, code)
      })
      await assert.rejects(() => f.dispatch(...add), new RegExp(code))
      assert.isUndefined(f.project.operation)
      assert.isUndefined(uploaded.installed())
      f.post(uploaded.complete, {}, () => uploaded.pointer)
      assert.deepEqual(await f.dispatch(...add), uploaded.pointer)
      assert.deepEqual(uploaded.installed(), uploaded.pointer)
      assert.isFalse(existsSync(uploaded.journal))
    })

  test('artifact add leaves the draft alone if {change} while the upload completes')
    .with([
      { change: 'the mission pauses', error: /Guest operation unavailable/ },
      { change: 'the lease expires', error: /lease_lost/ },
    ])
    .run(async ({ assert, cleanup }, { change, error }) => {
      const f = new ParticipantFixture(cleanup)
      const uploaded = f.uploadedArtifact()
      f.post(uploaded.complete, {}, () => {
        if (change === 'the mission pauses') f.mission.guest.workspace = false
        else f.resumeError = new RequestError(409, 'lease_lost')
        return uploaded.pointer
      })
      await assert.rejects(() => f.dispatch(...add), error)
      assert.isUndefined(uploaded.installed())
      assert.isUndefined(f.project.operation)
      assert.isTrue(existsSync(uploaded.journal))
    })

  test('a terminal artifact verification failure allows a new reservation', async ({
    assert,
    cleanup,
  }) => {
    const f = new ParticipantFixture(cleanup)
    const uploaded = f.uploadedArtifact()
    f.post(uploaded.complete, {}, () => {
      throw new RequestError(422, 'digest_mismatch')
    })
    await assert.rejects(() => f.dispatch(...add), /digest_mismatch/)
    assert.isFalse(existsSync(uploaded.journal))
    assert.isUndefined(uploaded.installed())
  })

  test('a lost guest exit after pointer installation requires explicit recovery', async ({
    assert,
    cleanup,
  }) => {
    const f = new ParticipantFixture(cleanup)
    const uploaded = f.uploadedArtifact(true)
    await assert.rejects(() => f.dispatch(...add), OutcomeUnknown)
    assert.deepEqual(uploaded.installed(), uploaded.pointer)
    const { operation } = (await f.dispatch('status')) as {
      operation: { command: string; id: string; target: string }
    }
    assert.deepInclude(operation, { command: 'artifact add', target: f.lease.id })
    assert.match(operation.id, uuid)
    await assert.rejects(() => f.dispatch('exec', '--', 'git', 'status'), /Unresolved artifact add/)
    f.power = 'stopped'
    assert.deepEqual(await f.dispatch('recover', operation.id), {
      acknowledged: operation.id,
      replayed: false,
    })
    await assert.rejects(() => f.dispatch(...add), /Move the existing pointer first/)
  })

  test('the reservation journal {action} its key after {code}')
    .with([
      { code: 'reservation_closed', status: 409, action: 'drops' },
      { code: 'key_reused', status: 409, action: 'keeps' },
      { code: 'artifact_unavailable', status: 503, action: 'keeps' },
    ])
    .run(async ({ assert, cleanup }, { code, status, action }) => {
      const { api, mission, project, lease } = new ParticipantFixture(cleanup)
      const file = { oid: 'd'.repeat(64), size: 12 }
      const root = '/work/attempts/' + lease.id
      const git = new Git(
        {
          root,
          home: '/work/homes/' + lease.id,
          repo: '/work/repo',
          timeoutMs: 10000,
          checkDisk() {
            throw new Error('Unexpected download')
          },
          async stream() {
            throw new Error('Unexpected upload')
          },
          async run(argv) {
            assert.equal(argv[4], 'probe')
            assert.equal(argv[5], root)
            if (argv[7] === 'mosaic.json') return Buffer.from('null')
            assert.equal(argv[7], 'scratch/data.bin')
            return Buffer.from(JSON.stringify(file))
          },
        },
        project.directory,
        project.path(lease.id)
      )
      let allocation: string | undefined
      api.request = async (path, body?: { key: string }) => {
        assert.equal(path, '/missions/mosaic/artifacts')
        assert.deepInclude(body, {
          sha256: file.oid,
          size: file.size,
          mediaType: 'application/octet-stream',
        })
        assert.match(body!.key, uuid)
        allocation ??= body!.key
        throw new RequestError(status, code)
      }
      const client = new ArtifactClient(
        api,
        '/missions/mosaic',
        git,
        {
          ...mission,
          slug: 'mosaic',
          artifactPath: 'mosaic.json',
          files: ['swarm.json', 'mosaic.json'],
          storage: { origin: 'https://storage.googleapis.com', bucket: 'bucket' },
        },
        (mutate) => mutate()
      )
      await assert.rejects(() => client.add('scratch/data.bin'), new RegExp(code))
      const journal = readdirSync(project.directory)
        .filter((name) => name.startsWith('upload-'))
        .map((name) => State.read(join(project.directory, name)))
      assert.deepEqual(journal, action === 'keeps' ? [{ key: allocation }] : [])
    })
})

test.group('Shared LFS uploads', () => {
  test('a failed create-only PUT when {reason}')
    .with([
      { reason: 'another agent stored the first object', status: 'stored' },
      { reason: 'the first object is still missing', status: 'missing' },
      { reason: 'the transfer identity changed', status: 'changed' },
    ])
    .run(async ({ assert, cleanup }, { status }) => {
      const f = new ParticipantFixture(cleanup)
      const { mission, project, lease } = f
      const transfer = randomUUID()
      const { tip } = f.journal({ transfer })
      const origin = 'https://storage.googleapis.com'
      mission.storage = { bucket: 'bucket', origin }
      const objects = ['x', 'y'].map((value) => ({ oid: digest(value), size: 1 }))
      const missing = objects.map(({ oid }) => oid)
      const git = new Git(
        {
          root: '/work/attempts/' + lease.id,
          home: '/work/homes/' + lease.id,
          repo: '/work/repo',
          timeoutMs: 10000,
          checkDisk() {
            throw new Error('Unexpected download')
          },
          async stream() {
            throw new Error('Unexpected stream')
          },
          async run(argv) {
            if (argv.includes('rev-parse')) return Buffer.from(tip)
            const index = missing.indexOf(argv[7])
            if (index < 0) throw new Error('Unexpected object')
            if (argv[4] === 'probe') return Buffer.from(JSON.stringify(objects[index]))
            if (argv[4] !== 'read') throw new Error('Unexpected guest request')
            return Buffer.from(index ? 'y' : 'x')
          },
        },
        project.directory,
        project.path(lease.id)
      )
      const path = '/transfers/' + transfer
      const uploads: string[] = []
      let state = 'uploading'
      f.get(path, () => ({
        id: uploads.length && status === 'changed' ? randomUUID() : transfer,
        state,
        missing: uploads.length && status !== 'missing' ? missing.slice(1) : missing,
      }))
      f.post('/lfs/credentials', { operation: 'upload', transfer }, () => ({ token: 'fixture' }))
      f.patch(path, { state: 'complete' }, () => {
        if (uploads.length !== objects.length) throw new Error('Incomplete transfer')
        state = 'ready'
        return { id: transfer, state, missing: [] }
      })
      const original = globalThis.fetch
      cleanup(() => {
        globalThis.fetch = original
      })
      globalThis.fetch = async (_, options) => {
        if (options?.method === 'PUT') {
          uploads.push(await new Response(options.body).text())
          return new Response(null, { status: uploads.length === 1 ? 412 : 200 })
        }
        const upload = {
          href:
            origin +
            '/bucket/staging/' +
            mission.slug +
            '/' +
            randomUUID() +
            '?X-Goog-Algorithm=GOOG4-RSA-SHA256',
          header: { 'x-goog-content-length-range': '1,1', 'x-goog-if-generation-match': '0' },
          expires_in: 60,
        }
        const object = { ...objects[uploads.length], authenticated: true, actions: { upload } }
        return Response.json(
          { transfer: 'basic', hash_algo: 'sha256', objects: [object] },
          { headers: { 'content-type': media } }
        )
      }
      const prepare = () =>
        new LfsClient(f.api, git, mission).prepare(f.state, {
          '.gitattributes': attributes,
          'swarm.json': '{}',
          'data/first': pointer(objects[0]),
          'data/second': pointer(objects[1]),
        })
      if (status === 'stored') {
        await prepare()
        assert.deepEqual(uploads, ['x', 'y'])
        assert.equal(state, 'ready')
        return
      }
      await assert.rejects(prepare, /LFS upload interrupted/)
      assert.deepEqual(uploads, ['x'])
      assert.equal(state, 'uploading')
    })
})

test.group('Participant storage destinations', () => {
  const id = '46abc290-733e-4e56-8435-5911d64cbced'
  const other = '04bce64c-f95a-463f-836d-023d713b9b93'
  const origin = 'https://storage.googleapis.com'
  const target = new StorageTarget({ slug: 'mosaic', storage: { origin, bucket: 'bucket' } })
  const object = origin + '/bucket/protected/mosaic/' + id
  const upload = origin + '/bucket/staging/mosaic/' + id + '?X-Goog-Algorithm=GOOG4-RSA-SHA256'
  const session =
    origin +
    '/upload/storage/v1/b/bucket/o?uploadType=resumable&upload_id=abc&name=staging%2Fmosaic%2F' +
    id

  test('accepts a pinned download for this mission and artifact', ({ assert }) => {
    const url = object + '?generation=34757'
    assert.equal(target.download(url, id).href, url)
  })

  test('refuses {reason} as a download destination')
    .with([
      {
        reason: 'another service',
        url: object.replace(origin, 'https://other.invalid') + '?generation=1',
      },
      { reason: 'credentials', url: object.replace('://', '://user:pass@') + '?generation=1' },
      { reason: 'raw line breaks', url: object + '?generation=\n1' },
      { reason: 'another bucket', url: object.replace('/bucket/', '/other/') + '?generation=1' },
      { reason: 'another mission', url: object.replace('mosaic', 'neptune') + '?generation=1' },
      { reason: 'another artifact', url: object.replace(id, other) + '?generation=1' },
      { reason: 'an unpinned object', url: object },
      { reason: 'a zero generation', url: object + '?generation=0' },
      { reason: 'multiple generations', url: object + '?generation=1&generation=2' },
    ])
    .run(({ assert }, { url }) => {
      assert.throws(
        () => target.download(url, id),
        /Unexpected storage URL|pinned storage generation/
      )
    })

  test('binds a resumable session to the allocated staging key', ({ assert }) => {
    assert.equal(target.session(session, id).href, session)
    assert.throws(() => target.session(session, other), /Unexpected upload session/)
  })

  test('rejects a duplicate {$self} on a resumable upload URL')
    .with(['name', 'uploadType', 'upload_id'])
    .run(({ assert }, key) => {
      assert.throws(
        () => target.session(session + '&' + key + '=duplicate', id),
        /Unexpected upload session/
      )
    })

  test('accepts an LFS PUT only for an allocated staging key', ({ assert }) => {
    assert.equal(target.upload(upload).href, upload)
    assert.throws(
      () => target.upload(upload.replace('staging', 'protected')),
      /Unexpected LFS upload/
    )
  })

  test('rejects an arbitrary storage origin on a mission', ({ assert }) => {
    assert.throws(
      () =>
        new StorageTarget({
          slug: 'mosaic',
          storage: { origin: 'https://arbitrary.invalid', bucket: 'bucket' },
        }),
      /Unexpected storage endpoint/
    )
  })

  test('rejects a second signing algorithm on an LFS upload', ({ assert }) => {
    assert.throws(() => target.upload(upload + '&X-Goog-Algorithm=other'), /Unexpected LFS upload/)
  })
})
