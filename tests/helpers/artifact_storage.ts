import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import type { TestContext } from '@japa/runner/core'
import db from '@adonisjs/lucid/services/db'
import swarm from '#config/swarm'
import { digest } from '#lib/protocol'
import type Pilot from '#tests/helpers/pilot'

export const path = '/api/v1/missions/mosaic/artifacts'
export const mediaType = 'application/octet-stream'

export async function pendingUpload(f: Pilot) {
  const { token, owner } = await f.user()
  const input = { sha256: digest('a'), size: 1, mediaType, key: randomUUID() }
  const start = await f.request(path, token, input)
  start.assertStatus(200)
  const { id, url } = start.body()
  return { token, input, url, key: { mission: 'mosaic', owner, id } }
}

export async function verifiedReplay(f: Pilot) {
  const { token, owner } = await f.user()
  const input = { sha256: digest('a'), size: 1, mediaType, key: randomUUID() }
  const [first, retry] = await Promise.all([
    f.request(path, token, input),
    f.request(path, token, input),
  ])
  first.assertStatus(200)
  retry.assertStatus(200)
  const { id, url } = first.body()
  const put = (session: string) =>
    fetch(session.replace(swarm.emulatorPublic, swarm.emulator!), { method: 'PUT', body: 'a' })
  const uploaded = await put(url)
  if (!uploaded.ok) throw new Error('Initial upload failed')
  const verified = await f.request(path + '/' + id + '/complete', token, {})
  verified.assertStatus(200)
  const key = { mission: 'mosaic', owner, id }
  const row = await db.from('artifacts').where(key).firstOrFail()
  return { key, row, replay: () => put(retry.body().url) }
}

export async function reservedBytes(f: Pilot, owner: number) {
  const balance = await db.from('artifact_usage').where({ mission: 'mosaic', owner }).firstOrFail()
  const mission = await f.mission('mosaic')
  return { owner: Number(balance.bytes), mission: Number(mission.artifactBytes) }
}

// The pinned GCS emulator acknowledges DELETE without revoking the grant.
// Model only uncommitted resumable sessions, with no external network access.
export async function useArtifactStorage(
  cleanup: TestContext['cleanup'],
  options: { delayIssuance?: boolean; failCancellation?: boolean } = {}
) {
  const endpoint = '/upload/storage/v1/b/' + swarm.bucket + '/o'
  const sessions = new Map<string, 'live' | 'cancelled' | 'completed'>()
  const issued = Promise.withResolvers<string>()
  const release = Promise.withResolvers<void>()
  const server = createServer(async (req, res) => {
    req.resume()
    const target = req.url ?? ''
    const { pathname, searchParams } = new URL(target, origin)
    if (req.method === 'POST' && pathname === endpoint) {
      const name = searchParams.get('name')
      if (
        !name?.startsWith('staging/mosaic/') ||
        searchParams.get('uploadType') !== 'resumable' ||
        searchParams.get('ifGenerationMatch') !== '0'
      )
        return res.writeHead(400).end()
      const query = new URLSearchParams({ name, uploadType: 'resumable', upload_id: randomUUID() })
      const session = endpoint + '?' + query
      sessions.set(session, 'live')
      issued.resolve(name)
      if (options.delayIssuance) await release.promise
      return res.writeHead(200, { location: origin + session }).end()
    }
    if (req.method === 'GET' && pathname.startsWith('/storage/v1/b/' + swarm.bucket + '/o/'))
      return res.writeHead(404).end()
    // Only the exact URL issued by this server can change its session.
    const state = sessions.get(target)
    if (!state) return res.writeHead(400).end()
    if (state !== 'live') return res.writeHead(410).end()
    if (req.method === 'DELETE') {
      if (options.failCancellation) return res.writeHead(503).end()
      sessions.set(target, 'cancelled')
      return res.writeHead(499).end()
    }
    if (req.method !== 'PUT') return res.writeHead(405).end()
    sessions.set(target, 'completed')
    return res.writeHead(200).end()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const previous = { emulator: swarm.emulator, emulatorPublic: swarm.emulatorPublic }
  cleanup(async () => {
    Object.assign(swarm, previous)
    release.resolve()
    const closed = once(server, 'close')
    server.close()
    server.closeAllConnections()
    await closed
  })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Missing storage address')
  const origin = 'http://127.0.0.1:' + address.port
  swarm.emulator = origin
  swarm.emulatorPublic = origin
  return { issued: issued.promise, release: release.resolve }
}
