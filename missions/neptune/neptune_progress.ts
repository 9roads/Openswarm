import { checker, dataset, parameters } from './checker.js'
import db from '@adonisjs/lucid/services/db'
import type { Published, Trx } from '#types/swarm'
import type { ResearchProgress } from '#types/discovery'
import type { CatalogueMatch, ConfirmedTrack, Marker, Sweep } from '#types/neptune'
import { answers, practice, survey } from './survey.js'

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
    WHERE e.outcome='passed' AND e.parameters=?::jsonb
      AND e.checker=? AND e.dataset=?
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
      [
        this.catalogue.map((o) => o.id),
        mission,
        mission,
        JSON.stringify(parameters),
        checker,
        dataset,
      ]
    )
  }

  async coverage(mission: string) {
    // These are claims of coverage. Only the method digest comes from the
    // admitted file manifest. A report alone never earns discovery credit.
    const { rows }: { rows: Sweep[] } = await db.rawQuery(
      `SELECT c.oid, o.handle AS owner, c.extension->'metadata'->'fields' AS fields,
              e.method
       FROM assessed_contributions c
       JOIN owners o ON o.id=c.owner AND NOT o.suspended
       JOIN LATERAL (
         SELECT v.dataset,v.checker,v.evidence->>'method' AS method FROM evaluations v
         WHERE (v.mission,v.oid)=(c.mission,c.oid) AND v.authority='automatic'
         ORDER BY v.created_at DESC,v.id DESC LIMIT 1
       ) e ON true
       WHERE c.mission=? AND c.visible AND NOT c.disputed AND NOT c.needs_review
         AND c.kind IN ('result','correction')
         AND e.dataset=? AND e.checker=? AND e.method IS NOT NULL
         AND jsonb_typeof(c.extension->'metadata'->'fields')='array'
         AND NOT EXISTS (SELECT 1 FROM mission_suspensions s
           WHERE (s.mission,s.owner)=(c.mission,c.owner))
       ORDER BY c.created_at DESC,c.oid LIMIT 513`,
      [mission, dataset, checker]
    )
    return { reports: rows.slice(0, 512), partial: rows.length > 512 }
  }

  // Draw submitted detections only. Missing visits and predictions have no marker.
  async tracks(mission: string): Promise<ConfirmedTrack[]> {
    const { rows }: { rows: ConfirmedTrack[] } = await db.rawQuery(
      `WITH probes AS MATERIALIZED (${shortlist}) ${checks}
         SELECT DISTINCT ON (a.object_id) a.object_id AS id, a.oid AS verification,
                m.evidence->>'field' AS field,m.evidence->'positions' AS positions
         FROM assessed a JOIN matches m ON (m.mission,m.oid)=(a.mission,a.oid)
         WHERE a.eligible AND a.source IS NOT NULL
         ORDER BY a.object_id,a.oid`,
      [this.catalogue.map((o) => o.id), mission, JSON.stringify(parameters), checker, dataset]
    )
    return rows
  }

  async read(mission: string): Promise<ResearchProgress> {
    const { progress } = await this.#matches(mission, false)
    return progress
  }

  async overview(mission: string) {
    const { progress, rows } = await this.#matches(mission, true)
    const object = progress.objects.find((o) => o.verification)
    const report = rows.find((row) => row.oid === object?.verification)
    // Only show positions from the very same eligible reproduction as the score.
    // Before then the labelled practice example is already public.
    const track =
      object && report?.positions
        ? { id: object.id, field: survey.field(object.field), positions: report.positions }
        : { id: null, field: practice.field(answers[0].field), positions: answers[0].positions }
    return { progress, track }
  }

  async #matches(mission: string, preview: boolean) {
    const { rows }: { rows: (CatalogueMatch & { positions: Marker[] | null })[] } =
      await db.rawQuery(
        `WITH probes AS MATERIALIZED (${shortlist}) ${checks}
       , ranked AS (
         -- Count both windows before selecting one proof. A full window of
         -- withdrawn reports can hide a verification behind a visible candidate.
         SELECT DISTINCT ON (object_id) mission,oid,object_id,source,eligible,
                count(*) FILTER (WHERE preferred AND source IS NOT NULL) OVER target = ${windowSize} AS "fullReports",
                count(*) FILTER (WHERE preferred AND source IS NULL) OVER target = ${windowSize} AS "fullObservations"
         FROM assessed
         WINDOW target AS (PARTITION BY object_id)
         ORDER BY object_id,eligible DESC,(source IS NOT NULL) DESC,oid
       )
       SELECT a.*,m.evidence->>'field' AS field,
              CASE WHEN ? AND a.eligible AND a.source IS NOT NULL
                   THEN m.evidence->'positions' END AS positions
       FROM ranked a LEFT JOIN matches m ON (m.mission,m.oid)=(a.mission,a.oid)`,
        [
          this.catalogue.map((o) => o.id),
          mission,
          JSON.stringify(parameters),
          checker,
          dataset,
          preview,
        ]
      )
    const matches = new Map(rows.map((row) => [row.object_id, row]))
    let partial = false
    const objects = this.catalogue.flatMap(({ id, scopes }) => {
      const proof = matches.get(id)
      if (!proof) return []
      const verified = proof.eligible && proof.source !== null
      if (!verified && (proof.fullReports || (!proof.eligible && proof.fullObservations)))
        partial = true
      if (!proof.eligible || !proof.field) return []
      const source = proof.source ?? proof.oid
      return [{ id, scopes, field: proof.field, source, verification: verified ? proof.oid : null }]
    })
    const confirmed = objects.filter((object) => object.verification).length
    const progress = {
      confirmed: objects.length ? confirmed : null,
      candidates: objects.length - confirmed,
      objects,
      ...(partial ? { partial: true } : {}),
    }
    return { progress, rows }
  }
}
