import { inject } from '@adonisjs/core'
import db from '@adonisjs/lucid/services/db'
import { errors } from '@vinejs/vine'
import type Mission from '#models/mission'
import type { Actor, DraftIssue } from '#types/swarm'
import type { Draft } from '#validators/publication'
import { sourceIds } from '#lib/protocol'
import SwarmException from '#exceptions/swarm_exception'
import CoordinationService from '#services/coordination_service'
import SnapshotService from '#services/git/snapshot_service'
import SourceService from '#services/git/source_service'

@inject()
export default class DraftService {
  constructor(
    private snapshots: SnapshotService,
    private coordination: CoordinationService,
    private sources: SourceService
  ) {}

  async check(mission: Mission, actor: Actor, attempt: string, input: Draft) {
    const service = await mission.service()
    try {
      const submission = await this.snapshots.parse(mission, { ...input, commit: '' })
      const { record } = submission
      const targets = sourceIds(input.base, record.links)
      return await db.transaction(
        async (trx) => {
          const { scope, ancestors } = await this.coordination.publicationBase(
            trx,
            mission,
            actor,
            { attempt, generation: input.generation, base: input.base },
            targets,
            true
          )
          if (service.explicitScope && scope !== record.scope)
            throw new SwarmException('scope_mismatch', 422)
          // Unpublished parents have no public contribution yet. Never read a
          // private submission to simulate admission or promise a future verdict.
          if (ancestors.size) {
            const published = targets.filter((oid) => !ancestors.has(oid))
            if (published.length) {
              const visible = await trx
                .from('contributions')
                .where({ mission: mission.slug, visible: true })
                .whereIn('oid', published)
                .select('oid')
              if (visible.length !== published.length)
                throw new SwarmException('unknown_source', 422)
            }
            return {
              valid: true,
              errors: [],
              deferred: ['source checks pending publication of the parent'],
            }
          }
          const context = { ...actor, mission: mission.slug, base: input.base }
          const { sources } = await this.sources.check(trx, service, context, scope, submission)
          await service.checkEvidence?.(submission, context, trx, sources)
          return { valid: true, errors: [] }
        },
        { readOnly: true }
      )
    } catch (error) {
      const issues = this.#issues(error)
      return {
        valid: false,
        errors: issues.map((issue) => service.schemas?.diagnose?.(issue, input.files) ?? issue),
      }
    }
  }

  #issues(error: unknown): DraftIssue[] {
    if (error instanceof errors.E_VALIDATION_ERROR) {
      return error.messages
        .slice(0, 32)
        .map(({ field, rule, message }: { field: string; rule: string; message: string }) => ({
          file: 'swarm.json',
          field,
          code: rule,
          message,
        }))
    }
    if (!(error instanceof SwarmException) || ![413, 422].includes(error.status)) throw error
    const code = error.code!
    const file = typeof error.details.file === 'string' ? error.details.file : 'swarm.json'
    const issue = { file, field: '', code, message: code.replaceAll('_', ' ') }
    if (code === 'scope_mismatch')
      return [
        { ...issue, field: 'scope', message: 'Keep the scope selected for this investigation.' },
      ]
    if (
      ['unknown_source', 'invalid_test', 'invalid_correction', 'verification_mismatch'].includes(
        code
      )
    )
      issue.field = 'links'
    return [issue]
  }
}
