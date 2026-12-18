import db from '@adonisjs/lucid/services/db'
import type { Published, Trx } from '#types/swarm'
import type { ResearchProgress } from '#types/discovery'
import type { CatalogueMatch } from '#types/neptune'

const windowSize = 9

// The index is a list of possible proofs, never an award. Shortlist results
// and checks separately so a popular observation cannot bury reproductions.
// Recheck visibility and the latest automatic verdict on every read.
const shortlist = `
  SELECT f.* FROM unnest(?::text[]) target(id)
  CROSS JOIN (VALUES(false),(true)) AS type(report)
  CROSS JOIN LATERAL (
    SELECT mission,oid,object_id,source,preferred FROM neptune_matches
    WHERE mission=? AND object_id=target.id AND (source IS NOT NULL)=type.report
    ORDER BY preferred DESC,oid LIMIT ${windowSize}
  ) f`

// A suspended author can have thousands of matching observations. Rotate
// through the history in bounded batches to surface alternatives. A stale
// preference can delay an alternative, but cannot preserve a withdrawn claim.
const rotate = `
  UNION (SELECT mission,oid,object_id,source,preferred FROM neptune_matches
    WHERE mission=? ORDER BY checked_at,oid LIMIT 32)`

const checks = `
  , wanted AS MATERIALIZED (
    SELECT mission,oid FROM probes UNION SELECT mission,source FROM probes WHERE source IS NOT NULL
  ), matches AS MATERIALIZED (
    SELECT c.mission,c.oid,c.owner,c.kind,e.evidence
    FROM wanted w
    JOIN assessed_contributions c ON (c.mission,c.oid)=(w.mission,w.oid)
    JOIN owners o ON o.id=c.owner AND NOT o.suspended
    JOIN LATERAL (
      SELECT checker,dataset,outcome,evidence,parameters FROM evaluations v
      WHERE (v.mission,v.oid)=(w.mission,w.oid) AND v.authority='automatic'
      ORDER BY v.created_at DESC,v.id DESC LIMIT 1
    ) e ON true
    WHERE e.outcome='passed' AND e.parameters='{}'::jsonb
      AND e.checker='synthetic-track-v1' AND e.dataset='neptune-fixture-v1'
      AND c.visible AND NOT c.disputed AND NOT c.needs_review
      AND NOT EXISTS (SELECT 1 FROM mission_suspensions s
        WHERE (s.mission,s.owner)=(c.mission,c.owner))
  ), assessed AS (
    SELECT p.*,EXISTS (
      SELECT 1 FROM matches m
      WHERE (m.mission,m.oid)=(p.mission,coalesce(p.source,p.oid))
        AND m.kind IN ('result','correction') AND m.evidence->>'object'=p.object_id
        AND (p.source IS NULL OR EXISTS (
          SELECT 1 FROM matches r JOIN edges l ON (l.mission,l.dependent)=(r.mission,r.oid)
          WHERE (r.mission,r.oid)=(p.mission,p.oid) AND r.kind='verification'
            AND r.owner<>m.owner AND r.evidence=m.evidence
            AND l.source=p.source AND l.relation='verifies'
        ))
    ) AS eligible FROM probes p
  )`

export default class NeptuneProgress {
  constructor(private catalogue: { id: string; scopes: string[] }[]) {}

  async index(contributions: Published[], trx: Trx) {
    const rows = contributions.flatMap(({ mission, oid, verdict, record }) => {
      const id = verdict.evidence.object
      if (verdict.outcome !== 'passed' || typeof id !== 'string') return []
      const source = record.links.find((l) => l.relation === 'verifies')?.target ?? null
      return [{ mission: mission.slug, oid, object_id: id, source }]
    })
    if (!rows.length) return
    await trx.table('neptune_matches').multiInsert(rows)
  }

  async refresh(mission: string) {
    await db.rawQuery(
      `WITH probes AS MATERIALIZED (${shortlist} ${rotate}) ${checks}
       UPDATE neptune_matches n SET preferred=a.eligible,checked_at=clock_timestamp()
       FROM assessed a WHERE (n.mission,n.oid)=(a.mission,a.oid)`,
      [this.catalogue.map((o) => o.id), mission, mission]
    )
  }

  async read(mission: string): Promise<ResearchProgress> {
    const { rows }: { rows: CatalogueMatch[] } = await db.rawQuery(
      `WITH probes AS MATERIALIZED (${shortlist}) ${checks}
       SELECT * FROM assessed ORDER BY oid`,
      [this.catalogue.map((o) => o.id), mission]
    )
    let partial = false
    const objects = this.catalogue.flatMap(({ id, scopes }) => {
      const proofs = rows.filter((r) => r.object_id === id)
      const report = proofs.find((r) => r.source && r.eligible)
      const source = report?.source ?? proofs.find((r) => !r.source && r.eligible)?.oid
      if (
        !report &&
        (proofs.filter((r) => r.source && r.preferred).length >= windowSize ||
          (!source && proofs.filter((r) => !r.source && r.preferred).length >= windowSize))
      )
        partial = true
      return source ? [{ id, scopes, source, verification: report?.oid ?? null }] : []
    })
    const confirmed = objects.filter((object) => object.verification).length
    return {
      confirmed: objects.length ? confirmed : null,
      candidates: objects.length - confirmed,
      objects,
      ...(partial ? { partial: true } : {}),
    }
  }
}
