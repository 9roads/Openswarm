import swarm from '#config/swarm'
import { inject } from '@adonisjs/core'
import vine from '@vinejs/vine'
import type { ResearchRecord } from '#lib/protocol'
import type { MissionService, Published, Submission, Trx, Verdict } from '#types/swarm'
import SwarmException from '#exceptions/swarm_exception'
import GridChecker from './checker.js'

const validator = vine.create({ rows: vine.array(vine.string().regex(/^[01]{5}$/)).fixedLength(5) })

@inject()
export default class MosaicService implements MissionService {
  constructor(private checker: GridChecker) {}

  files = ['swarm.json', 'grid.json', 'evidence.json']
  scopes = ['diamond']
  research = {
    objectives: this.scopes.map((scope) => ({ scope, label: scope })),
    resources: 'Use the diamond clues and a five-by-five binary grid in grid.json.',
    evidence: 'Compare matched lines and verify the submitted grid independently.',
    adaptive: swarm.adaptive,
  }
  artifactPath = 'evidence.json'
  draft = { 'grid.json': { rows: Array(5).fill('00000') } }

  async validate(record: ResearchRecord, files: Record<string, unknown>) {
    const grid = files['grid.json']
    const result = await validator.validate(grid)
    if (record.scope !== 'diamond' || Object.keys(grid as object).length !== 1)
      throw new SwarmException('invalid_grid', 422)
    return result
  }

  verify(submission: Submission): Verdict {
    return this.checker.verify(submission)
  }

  async resetProjection(mission: string, trx: Trx) {
    await trx.from('mosaics').where({ mission }).delete()
  }

  projections(mission: string, trx: Trx) {
    return [trx.from('mosaics').where({ mission }).orderBy('oid')]
  }

  async onPublished(c: Published, trx: Trx) {
    await this.projectBatch([c], trx)
  }

  async projectBatch(contributions: Published[], trx: Trx) {
    const rows = contributions
      .filter((c) => c.verdict.measured !== null)
      .map((c) => ({
        mission: c.mission.slug,
        oid: c.oid,
        matched_lines: c.verdict.measured,
      }))
    if (!rows.length) return
    await trx.table('mosaics').multiInsert(rows).onConflict(['mission', 'oid']).ignore()
  }
}
