import type { IndexRecord, Publication, Published, Trx } from '#types/swarm'

export default class ProjectionService {
  async index(trx: Trx, grant: Publication, contribution: Published, visible: boolean) {
    await this.indexBatch(trx, [{ grant, contribution, visible }])
  }

  async indexBatch(trx: Trx, records: IndexRecord[], replay = false) {
    if (!records.length) return
    const rows = records.map(({ grant, contribution: c, visible, createdAt }) => {
      const { record, input, digests, oid } = c
      return {
        mission: c.mission.slug,
        oid,
        push: grant.id,
        owner: grant.owner,
        kind: record.kind,
        version: record.v,
        scope: record.scope,
        title: record.title ?? '',
        summary: record.summary,
        tags: (record.tags ?? []).join(' '),
        extension: { input, digests, claimedScore: record.score, artifact: c.artifact },
        visible,
        checker_outcome: c.verdict.outcome,
        disputed: false,
        ...(createdAt ? { created_at: createdAt } : {}),
      }
    })
    const insert = trx.table('contributions').multiInsert(rows)
    if (replay) await insert.onConflict(['mission', 'oid']).merge()
    else await insert
    const edges = records.flatMap(({ grant, contribution: c }) => {
      const links = [{ target: grant.base, relation: 'base', why: 'Git parent' }, ...c.record.links]
      return links.map((link) => ({
        mission: c.mission.slug,
        dependent: c.oid,
        source: link.target,
        relation: link.relation,
        why: link.why,
      }))
    })
    await trx.table('edges').multiInsert(edges)
  }
}
