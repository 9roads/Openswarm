import ArtifactVerificationService from '#services/artifact_verification_service'
import { inject } from '@adonisjs/core'
import db from '@adonisjs/lucid/services/db'
import { isDeepStrictEqual } from 'node:util'
import { secretPattern } from '#lib/protocol'
import type { Publication, Submission, Attempt } from '#types/swarm'
import Mission from '#models/mission'
import SwarmException from '#exceptions/swarm_exception'
import { recordValidator, type Admission } from '#validators/publication'
import { pointerValidator } from '#validators/artifact'
import RecordFile from '../../git/record_file.js'
import CoordinationService from '#services/coordination_service'

@inject()
export default class AdmissionService {
  constructor(
    private coordination: CoordinationService,
    private artifacts: ArtifactVerificationService
  ) {}

  async parse(m: Mission, data: Pick<Admission, 'files' | 'commit'>): Promise<Submission> {
    const service = await m.service()
    const files = Object.keys(data.files)
    const raw = data.files['swarm.json']
    if (
      !raw ||
      files.some((name) => !service.files.includes(name)) ||
      secretPattern.test(data.commit)
    ) {
      throw new SwarmException('invalid_snapshot', 422)
    }
    const record = await new RecordFile(raw).validate(recordValidator)
    const inputs: Record<string, unknown> = {}
    const digests: Record<string, string> = {}
    for (const name of files) {
      const file = new RecordFile(data.files[name])
      digests[name] = file.sha256
      if (name !== 'swarm.json' && name !== service.artifactPath) inputs[name] = file.parse()
    }
    const input = await service.validate(record, inputs)
    const submission: Submission = { record, input, digests }
    if (service.artifactPath && data.files[service.artifactPath]) {
      submission.artifact = await new RecordFile(data.files[service.artifactPath]).validate(
        pointerValidator
      )
    }
    return submission
  }

  async admit(data: Admission) {
    const m = await Mission.resolve({ repo: data.repo })
    const mission = m.slug
    const submission = await this.parse(m, data)
    const { record, input } = submission
    const { links } = record
    const verifies = links.filter((link) => link.relation === 'verifies')
    if (submission.artifact) {
      const grant = await db
        .from('publications')
        .where({ mission, id: data.push, oid: data.tip, base: data.base })
        .first()
      if (!grant) throw new SwarmException('invalid_grant', 403)
      const item = await db
        .from('artifacts')
        .where({ mission, id: submission.artifact.artifact, owner: grant.owner, state: 'verified' })
        .first()
      if (!item) throw new SwarmException('unverified_artifact', 422)
      await this.artifacts.assertPinned(item)
    }

    return db.transaction(async (trx) => {
      await m.lock(trx)
      const key = { mission, id: data.push, oid: data.tip, base: data.base }
      const p: Publication = await trx
        .from('publications')
        .where(key)
        .whereRaw('expires_at>clock_timestamp()')
        .forUpdate()
        .first()
      if (!p || !['requested', 'admitted'].includes(p.state) || (p.tree && p.tree !== data.tree))
        throw new SwarmException('invalid_grant', 403)
      if (p.state === 'admitted' && !isDeepStrictEqual(p.submission, submission))
        throw new SwarmException('snapshot_changed')
      if (!(await m.canWrite(trx, p))) throw new SwarmException('revoked', 403)
      const attempt: Attempt = await trx
        .from('attempts')
        .where({ mission, id: p.attempt, owner: p.owner, agent: p.agent, generation: p.generation })
        .forUpdate()
        .first()
      if (
        !attempt ||
        attempt.tip !== p.base ||
        !(await this.coordination.current(trx, mission, attempt))
      )
        throw new SwarmException('lease_lost')
      const targets = [...new Set([p.base, ...links.map((link) => link.target)])]
      const sources = await trx
        .from('contributions')
        .where({ mission, visible: true })
        .whereIn('oid', targets)
      if (sources.length !== targets.length) throw new SwarmException('unknown_source', 422)
      if (
        links.some(
          (link) =>
            ['corrects', 'refutes'].includes(link.relation) &&
            !sources.some(
              (source) =>
                source.oid === link.target &&
                source.scope === record.scope &&
                source.kind !== 'seed'
            )
        )
      )
        throw new SwarmException('invalid_correction', 422)
      if (verifies.length) {
        const original = sources.find((row) => row.oid === verifies[0].target)
        if (
          original.kind === 'verification' ||
          original.scope !== record.scope ||
          original.owner === p.owner ||
          !isDeepStrictEqual(input, original.extension.input) ||
          submission.artifact?.sha256 !== original.extension.artifact?.sha256
        )
          throw new SwarmException('verification_mismatch', 422)
      }
      const approval = { approved: p.id, tip: p.oid, tree: data.tree }
      if (p.state === 'admitted') return approval
      const conflict = await trx
        .from('publications')
        .where({ mission })
        .whereIn('state', ['admitted', 'held', 'published'])
        .where((q) => q.where('oid', p.oid).orWhere({ attempt: p.attempt, state: 'admitted' }))
        .first()
      if (conflict) throw new SwarmException('reserved', 409)
      const usage = await trx
        .from('publications')
        .where({ mission, owner: p.owner })
        .whereRaw("admitted_at > now() - interval '1 day'")
        .sum('bytes as bytes')
        .first()
      if (Number(usage?.bytes) + data.bytes > 100 * 1024 * 1024)
        throw new SwarmException('push_quota', 429)
      if (submission.artifact) {
        const { artifact, sha256, size, mediaType } = submission.artifact
        const stored = await trx
          .from('artifacts')
          .where({
            mission,
            id: artifact,
            owner: p.owner,
            state: 'verified',
            sha256,
            size,
            media_type: mediaType,
          })
          .whereNotNull('generation')
          .forUpdate()
          .first()
        if (!stored) throw new SwarmException('unverified_artifact', 422)
        await trx
          .table('contribution_artifacts')
          .insert({ mission, push: p.id, owner: p.owner, artifact })
      }
      await trx
        .from('publications')
        .where(key)
        .update({
          state: 'admitted',
          submission,
          tree: data.tree,
          bytes: data.bytes,
          admitted_at: trx.raw('clock_timestamp()'),
          retry_at: trx.raw("clock_timestamp()+interval '10 seconds'"),
        })
      return approval
    })
  }
}
