import editor from '#config/editor'
import SnapshotService from '#services/git/snapshot_service'
import type { Admission } from '#validators/publication'
import LfsTransferService from '#services/lfs_transfer_service'
import ResearchTree from '#lib/research_tree'
import { sourceIds } from '#lib/protocol'
import type { ReservedObject } from '#types/lfs'
import ArtifactVerificationService from '#services/artifact_verification_service'
import { inject } from '@adonisjs/core'
import db from '@adonisjs/lucid/services/db'
import { isDeepStrictEqual } from 'node:util'
import type { Publication, Attempt } from '#types/swarm'
import Mission from '#models/mission'
import ScreeningGrant from '../../editorial/screening_grant.js'
import SwarmException from '#exceptions/swarm_exception'
import CoordinationService from '#services/coordination_service'

@inject()
export default class AdmissionService {
  constructor(
    private snapshots: SnapshotService,
    private coordination: CoordinationService,
    private transfers: LfsTransferService,
    private artifacts: ArtifactVerificationService
  ) {}

  async admit(data: Admission) {
    const m = await Mission.resolve({ repo: data.repo })
    const mission = m.slug
    const submission = await this.snapshots.parse(m, data)
    const service = await m.service()
    const { record, input } = submission
    const { links } = record
    const verifies = links.filter((link) => link.relation === 'verifies')
    let captured: ReservedObject[] = []
    if (submission.manifest) {
      const grant = await db
        .from('publications')
        .where({ mission, id: data.push, oid: data.tip, base: data.base })
        .first()
      if (!grant) throw new SwarmException('invalid_grant', 403)
      captured = await this.transfers.capture(m, grant, submission.manifest)
    }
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
      // The exact snapshot was submitted under a live lease. A later
      // decision cannot extend the lease or guarantee attempt completion.
      const screened = await trx
        .from('screenings')
        .where({
          mission,
          id: p.id,
          agent: p.agent,
          owner: p.owner,
          attempt: p.attempt,
          generation: p.generation,
          oid: p.oid,
          base: p.base,
          state: 'approved',
          action: p.action,
        })
        .select(
          'editor',
          trx.raw("snapshot->>'screeningGrant' as exemption, snapshot->>'commit' as commit")
        )
        .first()
      if (screened && (screened.commit !== data.commit || p.tree !== data.tree))
        throw new SwarmException('snapshot_changed')
      if (editor.screening.has(mission) && !screened?.editor && !screened?.exemption)
        throw new SwarmException('screening_required', 403)
      // A private child or a delayed send can outlive its exemption. Once
      // admitted, exact retries must be able to recover the same Git write.
      if (screened?.exemption && p.state === 'requested') {
        const grant = await ScreeningGrant.active(mission, p, trx)
        if (grant?.id !== screened.exemption)
          throw new SwarmException('inactive_screening_grant', 403)
      }
      const attempt: Attempt = await trx
        .from('attempts')
        .where({ mission, id: p.attempt, owner: p.owner, agent: p.agent, generation: p.generation })
        .forUpdate()
        .first()
      if (
        !attempt ||
        (!screened &&
          (attempt.tip !== p.base || !(await this.coordination.current(trx, mission, attempt))))
      )
        throw new SwarmException('lease_lost')
      if (service.explicitScope && attempt.scope !== record.scope)
        throw new SwarmException('scope_mismatch', 422)
      const targets = sourceIds(p.base, links)
      const sources = targets.length
        ? await trx.from('contributions').where({ mission, visible: true }).whereIn('oid', targets)
        : []
      if (sources.length !== targets.length) throw new SwarmException('unknown_source', 422)
      if (
        links.some(
          (link) =>
            ['corrects', 'refutes'].includes(link.relation) &&
            !sources.some((source) => source.oid === link.target && source.scope === record.scope)
        )
      )
        throw new SwarmException('invalid_correction', 422)
      if (
        links.some(
          (l) =>
            l.relation === 'tests' &&
            !sources.some((s) => s.oid === l.target && s.kind === 'hypothesis')
        )
      )
        throw new SwarmException('invalid_test', 422)
      if (verifies.length) {
        const original = sources.find((row) => row.oid === verifies[0].target)
        if (
          p.base !== original.oid ||
          !['result', 'failure', 'correction'].includes(original.kind) ||
          original.scope !== record.scope ||
          original.owner === p.owner ||
          !isDeepStrictEqual(input, original.extension.input) ||
          (submission.manifest &&
            !isDeepStrictEqual(
              new ResearchTree(submission.manifest).inputs,
              new ResearchTree(original.extension.files ?? []).inputs
            )) ||
          submission.artifact?.sha256 !== original.extension.artifact?.sha256
        )
          throw new SwarmException('verification_mismatch', 422)
      }
      const approval = { approved: p.id, tip: p.oid, tree: data.tree }
      // A retry can follow a failed ref creation. Recheck inherited
      // permissions and the retained generations before authorizing it.
      if (submission.manifest)
        await this.transfers.pin(m, p, submission.manifest, targets, captured, trx)
      if (p.state === 'admitted') return approval
      await service.authorize?.(submission, p, trx, sources)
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
