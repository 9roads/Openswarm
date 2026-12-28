import { generateKeyPairSync, randomUUID, sign } from 'node:crypto'
import swarm from '#config/swarm'
import { digest } from '#lib/protocol'
import PackReceipt from '#missions/pack/receipt'
import type Pilot from '#tests/helpers/pilot'
import { record } from '#tests/helpers/pilot'

export const api = '/api/v1/missions/pack'
export const file = Buffer.from('opaque test bytes')
const { publicKey, privateKey } = generateKeyPairSync('ed25519')
const run = 'fixture'
export const config = {
  run,
  publicKey: Buffer.from(publicKey.export({ format: 'jwk' }).x!, 'base64url').toString('hex'),
}

export async function prepare(
  f: Pilot,
  token: string,
  options: {
    target?: string
    bytes?: number
    nonce?: string
    age?: number
    source?: string
    decoded?: string
  } = {}
) {
  const attempt = await f.attempt(token, options.target ?? null, 'pack')
  const { input, data } = await f.grant(token, { slug: 'pack', complete: true, attempt })
  const mediaType = 'application/octet-stream'
  const pointer = await f.request(api + '/artifacts', token, {
    key: randomUUID(),
    sha256: digest(file),
    size: file.length,
    mediaType,
  })
  pointer.assertStatus(200)
  const { id, url } = pointer.body()
  const upload = await fetch(url.replace(swarm.emulatorPublic, swarm.emulator!), {
    method: 'PUT',
    body: new Uint8Array(file),
    headers: {
      'content-type': mediaType,
      'content-range': 'bytes 0-' + (file.length - 1) + '/' + file.length,
    },
  })
  if (!upload.ok) throw new Error('Upload failed')
  const saved = await f.request(api + '/artifacts/' + id + '/complete', token, {})
  saved.assertStatus(200)
  const trial = {
    source: options.source ?? digest(file),
    code: file.length,
    packet: digest('packet'),
    bytes: options.bytes ?? 12,
    decoded: options.decoded ?? PackReceipt.dataset,
  }
  const target = options.target ?? null
  const proof = {
    nonce: options.nonce ?? randomUUID(),
    run,
    issued: Date.now() - (options.age ?? 0),
    attempt: input.attempt,
    base: data.base,
    target,
  }
  const signature = sign(null, PackReceipt.bytes(trial, proof), privateKey).toString('hex')
  const links = target
    ? [{ relation: 'verifies', target, why: 'Check a new signed run of this source' }]
    : []
  data.files = {
    'swarm.json': JSON.stringify({
      ...record,
      scope: 'sensors',
      types: [target ? 'verification' : 'analysis'],
      score: 1,
      links,
    }),
    'trial.json': JSON.stringify(trial),
    'receipt.json': JSON.stringify({ ...proof, signature }),
    'evidence.json': JSON.stringify(saved.body()),
  }
  return { data, proof, trial }
}
