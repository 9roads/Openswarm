import PublicationTypes from '../../app/git/publication_types.js'
import { createPublicKey, verify } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import vine from '@vinejs/vine'
import swarm from '#config/swarm'
import { digest, oidPattern, type ResearchRecord } from '#lib/protocol'
import type { MissionService, Publication, Submission, Trx, Verdict } from '#types/swarm'
import SwarmException from '#exceptions/swarm_exception'
import PackReceipt from './receipt.js'

const sha = vine.string().regex(/^[a-f0-9]{64}$/)
const trialValidator = vine.create({
  source: sha.clone(),
  code: vine.number({ strict: true }).withoutDecimals().range([1, 16384]),
  packet: sha.clone(),
  bytes: vine.number({ strict: true }).withoutDecimals().range([1, 1048576]),
  decoded: sha.clone(),
})
const proofValidator = vine.create({
  run: vine.string().regex(/^[a-z0-9-]{1,48}$/),
  nonce: vine.string().uuid({ version: [4] }),
  issued: vine.number({ strict: true }).withoutDecimals().range([1, Number.MAX_SAFE_INTEGER]),
  attempt: vine.string().uuid(),
  base: vine.string().regex(oidPattern).nullable(),
  target: vine.string().regex(oidPattern).nullable(),
  signature: vine.string().regex(/^[0-9a-f]{128}$/),
})

export default class PackService implements MissionService {
  files = ['swarm.json', 'trial.json', 'receipt.json', 'evidence.json']
  scopes = ['sensors']
  draft = { 'trial.json': {} }
  artifactPath = 'evidence.json'
  proofPath = 'receipt.json'
  research = {
    objectives: [{ scope: 'sensors', label: 'Compress the recording losslessly' }],
    resources: 'Use the shared development recording and the operator’s Pack evaluator.',
    evidence: 'Test a hypothesis with a signed round trip. Compare stream plus source bytes.',
  }
  objectiveCohort = {
    checker: digest(PackReceipt.version),
    dataset: PackReceipt.dataset,
    parameters: { metric: 'source-plus-payload', run: swarm.pack?.run },
  }

  async validate(record: ResearchRecord, files: Record<string, unknown>) {
    const role = new PublicationTypes(record.types).role
    const config = swarm.pack
    if (!config || record.scope !== 'sensors') throw new SwarmException('invalid_pack_scope', 422)
    const raw = files['trial.json']
    if (
      isDeepStrictEqual(raw, {}) &&
      !files[this.proofPath] &&
      !['result', 'verification'].includes(role)
    )
      return {}
    if (role === 'hypothesis') throw new SwarmException('unexpected_trial', 422)
    const input = await trialValidator.validate(raw)
    const proof = await proofValidator.validate(files[this.proofPath])
    const rerun = role === 'dispute' ? 'refutes' : 'verifies'
    const targets = record.links.filter((link) => link.relation === rerun)
    if (role === 'dispute' && targets.length !== 1)
      throw new SwarmException('invalid_pack_target', 422)
    const target = targets[0]?.target ?? null
    if (
      !isDeepStrictEqual(raw, input) ||
      !isDeepStrictEqual(files[this.proofPath], proof) ||
      proof.run !== config.run ||
      proof.target !== target ||
      !verify(
        null,
        PackReceipt.bytes(input, proof),
        createPublicKey({
          format: 'jwk',
          key: {
            kty: 'OKP',
            crv: 'Ed25519',
            x: Buffer.from(config.publicKey, 'hex').toString('base64url'),
          },
        }),
        Buffer.from(proof.signature, 'hex')
      )
    )
      throw new SwarmException('invalid_pack_receipt', 422)
    return input
  }

  // The attempt is bound to the authenticated owner and device by admission.
  // Reserve once in that same transaction. An admitted retry skips this hook.
  async authorize(
    { proof, input, artifact }: Submission,
    p: Publication,
    trx: Trx,
    sources: Parameters<NonNullable<MissionService['authorize']>>[3]
  ) {
    if (!proof && !artifact) return
    if (
      !proof ||
      !artifact ||
      input.source !== artifact.sha256 ||
      input.code !== artifact.size ||
      proof.attempt !== p.attempt ||
      proof.base !== p.base
    )
      throw new SwarmException('pack_binding_mismatch', 422)
    if (proof.target) {
      const original = sources.find((source) => source.oid === proof.target)
      if (
        !original ||
        original.extension.artifact?.sha256 !== input.source ||
        original.owner === p.owner
      )
        throw new SwarmException('invalid_pack_target', 422)
    }
    const age = Date.now() - Number(proof.issued)
    if (age < -30000 || age > 5 * 60000) throw new SwarmException('stale_pack_receipt', 422)
    const rows = await trx
      .table('pack_receipts')
      .insert({ mission: p.mission, push: p.id, nonce: proof.nonce })
      .onConflict(['mission', 'nonce'])
      .ignore()
      .returning('nonce')
    if (!rows.length) throw new SwarmException('pack_receipt_reused', 422)
  }

  verify({ record, input, proof }: Submission): Verdict {
    const disputed = record.types.includes('dispute')
    if (!proof)
      return {
        ...this.objectiveCohort,
        outcome: 'unscored',
        measured: null,
        evidence: disputed ? { report: 'partial' } : {},
      }
    const exact = input.decoded === PackReceipt.dataset
    const passed = exact && !record.types.includes('failure') && !disputed
    return {
      ...this.objectiveCohort,
      outcome: passed ? 'passed' : 'failed',
      measured: passed ? Number(input.code) + Number(input.bytes) : null,
      evidence: {
        ...input,
        nonce: proof.nonce,
        exact,
        ...(disputed ? { report: exact ? 'partial' : 'failed' } : {}),
      },
    }
  }

  async onPublished() {}
}
