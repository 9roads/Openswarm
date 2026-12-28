import { inject } from '@adonisjs/core'
import { isDeepStrictEqual } from 'node:util'
import { sourceIds } from '#lib/protocol'
import ResearchTree from '#lib/research_tree'
import CoordinationService from '#services/coordination_service'
import SwarmException from '#exceptions/swarm_exception'
import type { MissionService, Publication, Submission, Trx } from '#types/swarm'

@inject()
export default class SourceService {
  constructor(private coordination: CoordinationService) {}

  async check(
    trx: Trx,
    service: MissionService,
    context: Pick<Publication, 'mission' | 'agent' | 'owner' | 'base'>,
    scope: string | null | undefined,
    submission: Submission
  ) {
    const { mission } = context
    const { record, input } = submission
    const { links } = record
    const verifies = links.filter((link) => link.relation === 'verifies')
    if (service.explicitScope && scope !== record.scope)
      throw new SwarmException('scope_mismatch', 422)
    const targets = sourceIds(context.base, links)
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
        context.base !== original.oid ||
        !isDeepStrictEqual(input, original.extension.input) ||
        (submission.manifest &&
          !isDeepStrictEqual(
            new ResearchTree(submission.manifest).inputs,
            new ResearchTree(original.extension.files ?? []).inputs
          )) ||
        submission.artifact?.sha256 !== original.extension.artifact?.sha256
      )
        throw new SwarmException('verification_mismatch', 422)
      await this.coordination.assertVerifier(trx, service, context, original, record.scope)
    }
    return { targets, sources }
  }
}
