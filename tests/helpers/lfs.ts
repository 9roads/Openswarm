import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createServer, request } from 'node:http'
import db from '@adonisjs/lucid/services/db'
import swarm from '#config/swarm'
import { digest } from '#lib/protocol'
import type { LfsObject, ResearchRecord } from '#types/protocol'
import type { StorageAction } from '#types/lfs'
import ResearchPilot, { api, mission } from '#tests/helpers/research'

export const batches = '/info/lfs/objects/batch'
export const transfers = api + '/transfers'
export const credentials = api + '/lfs/credentials'
export const media = 'application/vnd.git-lfs+json'
export const field = Buffer.from('field-17')
export const object = { oid: digest(field), size: field.length }
export const pointer = ({ oid, size }: LfsObject) =>
  'version https://git-lfs.github.com/spec/v1\noid sha256:' + oid + '\nsize ' + size + '\n'
export const paths = {
  'research/detect.py': '# method\n',
  'data/field': pointer(object),
  'data/sub/copy': pointer(object),
}

export default class LfsPilot extends ResearchPilot {
  isolatedStorage() {
    if (
      swarm.bucket !== 'openswarm-artifacts-test' ||
      !swarm.emulator ||
      !['127.0.0.1', 'localhost', 'gcs'].includes(new URL(swarm.emulator).hostname)
    )
      throw new Error('Tests require an isolated local storage emulator')
    return async () => {
      for (const row of await db.from('artifacts')) {
        for (const key of [row.staging, row.object_key])
          await fetch(
            swarm.emulator + '/storage/v1/b/' + swarm.bucket + '/o/' + encodeURIComponent(key),
            { method: 'DELETE' }
          )
      }
    }
  }

  async isolated() {
    const purge = this.isolatedStorage()
    const cleanup = await this.setup()
    return async () => {
      cleanup()
      await purge()
    }
  }

  async credential(token: string, transfer?: string) {
    const res = await this.request(credentials, token, {
      operation: transfer ? 'upload' : 'download',
      transfer,
    })
    res.assertStatus(200)
    res.assertHeader('cache-control', 'no-store')
    return res.body().token as string
  }

  batch(grant: string, input: object, origin = api) {
    return this.client
      .post(origin + batches)
      .header('authorization', 'Basic ' + Buffer.from('openswarm-lfs:' + grant).toString('base64'))
      .json(input)
      .header('content-type', media + '; charset=utf-8')
      .header('accept', media)
  }

  async actions(grant: string, operation: 'upload' | 'download', objects = [object]) {
    const res = await this.batch(grant, {
      objects,
      operation,
      hash_algo: 'sha256',
      transfers: ['basic'],
      ref: { name: 'refs/heads/main' },
    })
    res.assertStatus(200)
    res.assertHeader('cache-control', 'no-store')
    return res.body().objects
  }

  // Inside the Compose network the emulator has a different hostname.
  // Route the raw XML API PUT to the same loopback virtual host in both profiles.
  async put(action: StorageAction, bytes = field) {
    const url = new URL(action.href)
    if (
      url.origin !== swarm.emulatorPublic ||
      !url.pathname.startsWith('/' + swarm.bucket + '/staging/')
    )
      throw new Error('Unexpected storage origin')
    const target = new URL(url.pathname + url.search, swarm.emulator)
    return new Promise<void>((resolve, reject) => {
      const put = request(
        target,
        {
          method: 'PUT',
          headers: { ...action.header, 'host': '127.0.0.1', 'content-length': bytes.length },
        },
        (res) => {
          res.resume()
          res.on('end', () =>
            res.statusCode === 200 ? resolve() : reject(new Error('PUT failed ' + res.statusCode))
          )
        }
      )
      put.on('error', reject)
      put.end(bytes)
    })
  }

  async prepare(
    token: string,
    base: string | null = null,
    extra: Record<string, string> = paths,
    record: Partial<ResearchRecord> = {},
    available?: string[]
  ) {
    const result = await this.reservation(token, base, record, undefined, extra)
    if (available) result.input.available = available
    const prepared = await this.request(transfers, token, result.input)
    prepared.assertStatus(200)
    prepared.assertHeader('cache-control', 'no-store')
    const id = prepared.body().id as string
    return {
      ...result,
      id,
      missing: prepared.body().missing as string[],
      complete: () => this.finishTransfer(token, id),
      ticket: () => this.request(api + '/pushes', token, result.push),
      ready: async () => {
        const completed = await this.finishTransfer(token, id)
        completed.assertStatus(200)
        completed.assertHeader('cache-control', 'no-store')
        const grant = await this.request(api + '/pushes', token, result.push)
        grant.assertStatus(200)
        result.data.push = grant.body().id
        return result.data
      },
    }
  }

  async publishFiles(token: string) {
    const r = await this.prepare(token)
    await this.upload(token, r.id)
    await this.publish(token, await r.ready())
    return r.data.tip
  }

  // Reuse a real, verified generation and create just the published
  // references that the provenance query reads.
  async inheritors(origin: string, count: number) {
    const p = await db.from('publications').where({ mission, oid: origin }).firstOrFail()
    const file = await db
      .from('publication_files')
      .where({ mission, push: p.id, path: 'data/field' })
      .firstOrFail()
    const rows = Array.from({ length: count }, (_, i) => ({
      id: randomUUID(),
      oid: digest('child-' + i).slice(0, 40),
    }))
    await db.table('publications').multiInsert(
      rows.map(({ id, oid }) => ({
        mission,
        id,
        oid,
        owner: p.owner,
        agent: p.agent,
        attempt: p.attempt,
        generation: p.generation,
        fingerprint: digest(oid),
        action: p.action,
        request_key: randomUUID(),
        ref: 'refs/swarm/c/' + oid,
        state: 'published',
        expires_at: p.expires_at,
        base: origin,
      }))
    )
    await db.table('contributions').multiInsert(
      rows.map(({ id, oid }) => ({
        mission,
        oid,
        push: id,
        owner: p.owner,
        kind: 'result',
        types: ['analysis'],
        scope: 'icy-bodies',
        summary: 'Uses prior data.',
      }))
    )
    await db.table('publication_files').multiInsert(
      rows.map(({ id }, i) => ({
        ...file,
        push: id,
        source: i ? rows[i - 1].oid : origin,
      }))
    )
    return rows.map(({ oid }) => oid)
  }

  // Hold a real emulator response until a concurrent owner operation
  // has committed. This also detects accidental SQL locks during I/O.
  async duringMetadataRead(interrupt: () => Promise<void>, complete: () => Promise<void>) {
    const emulator = swarm.emulator!
    const probe: { called: boolean; failure?: unknown } = { called: false }
    const relay = createServer(async (req, res) => {
      if (req.method !== 'GET' || !req.url?.startsWith('/storage/v1/'))
        return res.writeHead(400).end()
      try {
        const upstream = await fetch(emulator + req.url)
        const body = await upstream.text()
        if (!probe.called) {
          probe.called = true
          await interrupt()
        }
        res.writeHead(upstream.status, { 'content-type': 'application/json' }).end(body)
      } catch (error) {
        probe.failure = error
        res.writeHead(400).end()
      }
    })
    relay.listen(0, '127.0.0.1')
    await once(relay, 'listening')
    try {
      const address = relay.address()
      if (!address || typeof address === 'string') throw new Error('Missing relay address')
      swarm.emulator = 'http://127.0.0.1:' + address.port
      await complete()
      if (!probe.called) throw new Error('Expected a staging read')
      if (probe.failure) throw probe.failure
    } finally {
      swarm.emulator = emulator
      relay.close()
    }
  }

  async storage(key: string) {
    return fetch(swarm.emulator + '/storage/v1/b/' + swarm.bucket + '/o/' + encodeURIComponent(key))
  }

  async replace(key: string, bytes: Buffer) {
    return fetch(
      swarm.emulator +
        '/upload/storage/v1/b/' +
        swarm.bucket +
        '/o?uploadType=media&name=' +
        encodeURIComponent(key),
      { method: 'POST', body: new Uint8Array(bytes) }
    )
  }

  async upload(token: string, id: string, bytes = field, expected = object) {
    const grant = await this.credential(token, id)
    const [item] = await this.actions(grant, 'upload', [expected])
    await this.put(item.actions.upload, bytes)
  }
}

declare module '@japa/runner/core' {
  interface TestContext {
    lfs: LfsPilot
  }
}
