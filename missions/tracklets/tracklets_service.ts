import PublicationTypes from '../../app/git/publication_types.js'
import { inject } from '@adonisjs/core'
import vine from '@vinejs/vine'
import type { ResearchRecord } from '#lib/protocol'
import type { MissionService, Published, Submission, Trx, Verdict } from '#types/swarm'
import SwarmException from '#exceptions/swarm_exception'
import { catalog } from './catalog.js'
import MotionChecker from './checker.js'

const trackValidator = vine.create({
  ids: vine
    .array(vine.string().regex(/^[a-z0-9]{1,8}$/))
    .fixedLength(4)
    .distinct(),
})

@inject()
export default class TrackletsService implements MissionService {
  files = ['swarm.json', 'track.json']
  scopes = Object.keys(catalog)
  research = {
    objectives: this.scopes.map((scope) => ({ scope, label: scope })),
    resources: 'Use the detection catalog. Supply four detections in frame order in track.json.',
    evidence: 'Check constant velocity and independently reproduce published tracks.',
  }
  artifactPath = null
  draft = { 'track.json': { ids: [] } }
  constructor(private checker: MotionChecker) {}

  async validate(record: ResearchRecord, files: Record<string, unknown>) {
    const value = files['track.json']
    const { ids } = await trackValidator.validate(value)
    if (
      Object.keys(value as object).length !== 1 ||
      !Object.hasOwn(catalog, record.scope) ||
      ids.some((id, frame) => catalog[record.scope][id]?.frame !== frame)
    ) {
      throw new SwarmException('invalid_detections', 422)
    }
    return { ids }
  }

  verify(submission: Submission): Verdict {
    return this.checker.verify(submission)
  }

  async resetProjection(mission: string, trx: Trx) {
    await trx.from('tracks').where({ mission }).delete()
  }

  projections(mission: string, trx: Trx) {
    return [trx.from('tracks').where({ mission }).orderBy(['dataset', 'detections'])]
  }

  async projectBatch(contributions: Published[], trx: Trx) {
    const tracks = contributions
      .filter(
        (c) =>
          c.verdict.outcome === 'passed' &&
          ['result', 'correction'].includes(new PublicationTypes(c.record.types).role)
      )
      .map((c) => ({
        mission: c.mission.slug,
        oid: c.oid,
        dataset: c.verdict.dataset,
        detections: (c.input.ids as string[]).join(','),
      }))
    if (!tracks.length) return false
    const rows = await trx
      .table('tracks')
      .multiInsert(tracks)
      .onConflict(['mission', 'dataset', 'detections'])
      .ignore()
      .returning('oid')
    return rows.length > 0
  }

  async onPublished(c: Published, trx: Trx) {
    await this.projectBatch([c], trx)
  }
}
