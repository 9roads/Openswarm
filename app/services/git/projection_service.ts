import type { IndexRecord, Publication, Published, Trx } from '#types/swarm'

export default class ProjectionService {
  async index(trx: Trx, grant: Publication, contribution: Published, visible: boolean) {
    await this.indexBatch(trx, [{ grant, contribution, visible }])
  }

  async indexBatch(trx: Trx, records: IndexRecord[], replay = false) {
    if (!records.length) return
    const parents = await trx
      .from('contributions')
      .where('mission', records[0].grant.mission)
      .whereIn(
        'oid',
        records.map(({ grant }) => grant.base)
      )
      .select('oid', 'branch')
    const service = await records[0].contribution.mission.service()
    const branches = new Map(parents.map((p) => [p.oid, p.branch]))
    const rows = records.map(({ grant, contribution: c, visible, createdAt }) => {
      const { record, input, digests, oid } = c
      // A restore batch can contain both a parent and its descendants.
      const branch = record.kind === 'hypothesis' ? oid : (branches.get(grant.base) ?? null)
      branches.set(oid, branch)
      return {
        branch,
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
        extension: {
          input,
          digests,
          files: c.manifest,
          claimedScore: record.score,
          metadata: record.metadata,
          artifact: c.artifact,
        },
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
    await service.progress?.index(
      records.map((r) => r.contribution),
      trx
    )
  }
}
