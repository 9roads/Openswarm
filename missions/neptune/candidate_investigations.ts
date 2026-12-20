import db from '@adonisjs/lucid/services/db'
import SwarmException from '#exceptions/swarm_exception'
import type { Publication, Trx } from '#types/swarm'
import type { Candidate, CandidateDetail, CheckName, CandidateRow } from '#types/neptune'
import { digest } from '#lib/protocol'
import type { Checklist } from '#types/discovery'
import { checks } from './neptune_validator.js'

// The first observation anchors a discovery. A later track joins only via
// its explicit, admitted citation. Never infer identity from field or score.
const observations = `
  SELECT c.mission,c.oid AS source,c.scope,c.created_at,o.handle AS owner,
    coalesce(link.source,c.oid) AS discovery,link.source AS linked_to,link.why,
    c.extension->'input'->>'field' AS field,c.owner AS author,
    c.disputed OR c.needs_review AS review
  FROM assessed_contributions c JOIN owners o ON o.id=c.owner AND NOT o.suspended
  LEFT JOIN edges link ON (link.mission,link.dependent,link.relation)=(c.mission,c.oid,'builds_on')
    AND link.source=c.extension->'metadata'->>'discovery'
  WHERE c.mission=? AND c.visible AND c.kind IN ('result','correction')
    AND c.extension->'input'->>'field' IS NOT NULL
    AND jsonb_typeof(c.extension->'input'->'measurements')='array'
    AND c.extension->'metadata'->'fields' @> jsonb_build_array(c.extension->'input'->>'field')
    AND EXISTS (SELECT 1 FROM jsonb_array_elements(c.extension->'files') f
      WHERE f->>'path' LIKE 'research/%.py' AND (f->>'bytes')::int>0)
    AND NOT EXISTS (SELECT 1 FROM mission_suspensions s
      WHERE (s.mission,s.owner)=(c.mission,c.owner))`

const availableObservations = `
  WITH observations AS NOT MATERIALIZED (${observations})
  SELECT m.source,m.author,m.discovery
  FROM observations m JOIN observations root ON root.source=m.discovery
  WHERE root.linked_to IS NULL`

const discoveries = `
  SELECT c.mission,c.source,c.scope,c.created_at,c.owner,c.field,members.*
  FROM observations c
  CROSS JOIN LATERAL (
    SELECT count(*)::int + 1 AS "observationCount",c.review OR coalesce(bool_or(m.review),false) AS review
    FROM observations m WHERE m.linked_to=c.source
  ) members
  WHERE c.linked_to IS NULL`

// Generic moderation flags remain intact. Each dispute since the most
// recent administrative clearance needs its own checklist decision. The
// disputed event records the exact contribution that raised the objection.
// A decision necessarily cites disputed work, so only a direct challenge to
// the decision itself reopens the pair.
const objections = `
  SELECT b.oid,b.owner,d.oid AS resolution,d.decision,d.disputed AS challenged,
    d.oid IS NULL OR d.disputed OR d.decision='inconclusive' AS pending
  FROM moderation_events event
  LEFT JOIN eligible b ON (b.mission,b.oid)=(event.mission,event.reason)
  LEFT JOIN LATERAL (
    SELECT v.oid,v.disputed,v.extension->'metadata'->>'resolution' AS decision
    FROM edges e JOIN eligible v ON (v.mission,v.oid)=(e.mission,e.dependent)
    JOIN edges f ON (f.mission,f.dependent)=(v.mission,v.oid)
    WHERE (e.mission,e.source,e.relation)=(b.mission,b.oid,'builds_on')
      AND f.source=r.oid AND f.relation='uses_data'
      AND v.extension->'metadata'->>'resolution' IS NOT NULL
      AND v.owner NOT IN (r.owner,b.owner) AND v.scope=r.scope
    ORDER BY v.created_at DESC,v.oid DESC LIMIT 1
  ) d ON true
  WHERE r.disputed AND (event.mission,event.oid)=(r.mission,r.oid)
    AND event.action='disputed' AND NOT EXISTS (
      SELECT 1 FROM moderation_events cleared
      WHERE (cleared.mission,cleared.oid)=(r.mission,r.oid)
        AND cleared.action='resolve' AND cleared.id>event.id)`

const eligible = `
  SELECT c.* FROM contributions c JOIN owners o ON o.id=c.owner AND NOT o.suspended
  WHERE c.visible AND NOT EXISTS (SELECT 1 FROM mission_suspensions s
    WHERE (s.mission,s.owner)=(c.mission,c.owner))`

// A newer finding replaces an account's position, never a formal objection.
// An upheld objection excludes copies of that measurement even after a repost.
const evidence = `
  SELECT p.source,obs.source AS observation,r.scope,r.oid,r.created_at,r.owner,m->>'check' AS question,
    m->>'method' AS method,m->>'outcome' AS outcome,
    r.needs_review OR (r.disputed AND coalesce(a.pending,true)) AS flagged,
    a.objection,a.actionable AS pending,
    bool_or(coalesce(a.invalid,false)) OVER (
      PARTITION BY p.source,m->>'check',r.owner,
        lower(regexp_replace(m->>'measurement','[[:space:]]+','','g'))
    ) AS excluded,
    row_number() OVER (PARTITION BY p.source,m->>'check',r.owner
      ORDER BY r.created_at DESC,r.oid DESC)=1 AS current
  FROM members obs JOIN edges e ON (e.mission,e.source)=(obs.mission,obs.source)
  JOIN assessed_contributions r ON (r.mission,r.oid)=(e.mission,e.dependent)
  JOIN owners o ON o.id=r.owner AND NOT o.suspended
  CROSS JOIN LATERAL (SELECT r.extension->'metadata' AS m) meta
  LEFT JOIN LATERAL (
    SELECT bool_or(x.pending) AS pending,bool_or(x.pending AND x.oid IS NOT NULL) AS actionable,
      bool_or(NOT x.pending AND x.decision='upheld') AS invalid,
      (array_agg(jsonb_build_object('oid',x.oid,'resolution',x.resolution,
        'decision',x.decision,'challenged',coalesce(x.challenged,false))
        ORDER BY x.pending DESC,x.oid) FILTER (WHERE x.oid IS NOT NULL))[1] AS objection
    FROM (${objections}) x
  ) a ON r.disputed
  WHERE r.visible AND r.scope=obs.scope
    AND m->>'check' IS NOT NULL
    AND ((e.relation='builds_on' AND r.kind IN ('result','failure'))
      OR (e.relation='verifies' AND r.kind='verification' AND r.owner<>obs.author))
    AND NOT EXISTS (SELECT 1 FROM mission_suspensions s
      WHERE (s.mission,s.owner)=(r.mission,r.owner))`

// Keep the primary key and the source edge lookups separate so each can
// use its own index, including when sampling many discoveries for rechecks.
const assessment = `
  WITH members AS MATERIALIZED (
    SELECT * FROM observations WHERE source=p.source
    UNION ALL
    SELECT * FROM observations WHERE linked_to=p.source
  ), findings AS MATERIALIZED (${evidence}),
  counts AS (
    SELECT source,question,count(*)::int AS reports,
      count(*) FILTER (WHERE current AND NOT flagged AND NOT excluded AND outcome='supports')::int AS supporters,
      bool_or(flagged) AS flagged,
      count(*) FILTER (WHERE current AND NOT excluded AND outcome='challenges')::int AS challenges,
      count(DISTINCT lower(regexp_replace(method,'[[:space:]]+','','g')))
        FILTER (WHERE current AND NOT flagged AND NOT excluded AND outcome='supports')::int AS methods,
      (array_agg(json_build_object('finding',oid,'objection',objection->>'oid','scope',scope)
        ORDER BY oid) FILTER (WHERE pending AND objection IS NOT NULL))[1] AS pending
    FROM findings GROUP BY source,question
  ), statuses AS (
    SELECT *,CASE WHEN flagged OR challenges>0 THEN 'disputed'
      WHEN supporters>=2 AND (question='reproduction' OR methods>=2) THEN 'corroborated'
      WHEN supporters>0 THEN 'supported' ELSE 'open' END AS status FROM counts
  )`

const clearCandidates = discoveries + ' AND NOT members.review'

// Start with the partial index of visible supporting findings. Two distinct
// accounts are necessary but not sufficient. Reapply the full assessment to
// handle revisions, objections, exclusions and suspensions in the same snapshot.
const possible = `
  SELECT obs.discovery
  FROM contributions r JOIN edges e ON (e.mission,e.dependent)=(r.mission,r.oid)
  JOIN observations obs ON (obs.mission,obs.source)=(e.mission,e.source)
  WHERE r.visible AND r.extension->'metadata'->>'check' IS NOT NULL
    AND r.extension->'metadata'->>'outcome'='supports'
    AND e.relation IN ('builds_on','verifies')
  GROUP BY obs.discovery,r.extension->'metadata'->>'check'
  HAVING count(DISTINCT r.owner)>=2`

// Each (discovery, check) owns a slice of the draw proportional to 1/supporters.
// Stable ordering makes the draw repeatable without weighting by Git ID gaps.
const recheck = `
  SELECT source,scope,owner,field,review,"observationCount",totals,recheck FROM (
    SELECT p.source,p.scope,p.owner,p.field,p.review,p."observationCount",ARRAY[t.summary] AS totals,true AS recheck,
      sum(1.0/t.supporters) OVER (ORDER BY p.source,t.question) AS cumulative,
      sum(1.0/t.supporters) OVER () AS total
    FROM (${clearCandidates} AND c.source IN (${possible})) p
    CROSS JOIN LATERAL (
      ${assessment}
      SELECT s.question,s.supporters,row_to_json(s) AS summary
      FROM statuses s
      WHERE s.status='corroborated'
        AND (s.question<>'reproduction' OR EXISTS (SELECT 1 FROM members m WHERE m.author<>?))
    ) t
  ) weighted WHERE cumulative > ?::numeric * total ORDER BY cumulative LIMIT 1`

export default class CandidateInvestigations {
  async requireDiscovery(trx: Trx, publication: Publication, source: string) {
    const { rows } = await trx.rawQuery(
      `SELECT 1 FROM (${observations}) obs WHERE source=? AND source=discovery`,
      [publication.mission, source]
    )
    if (!rows.length) throw new SwarmException('invalid_discovery_target', 422)
  }

  async requireCandidate(
    trx: Trx,
    publication: Publication,
    source: string,
    scope: string,
    peer: boolean
  ) {
    const {
      rows: [candidate],
    } = await trx.rawQuery(availableObservations + ' AND m.source=? AND m.scope=?', [
      publication.mission,
      source,
      scope,
    ])
    if (!candidate || (peer && candidate.author === publication.owner))
      throw new SwarmException('invalid_check_target', 422)
  }

  async requireObjection(
    trx: Trx,
    publication: Publication,
    scope: string,
    finding: string,
    objection: string
  ) {
    // Admission holds the mission lock. Reserve this pair until the first
    // decision is published or its pending Git grant is reconciled.
    const pair = [
      { target: finding, relation: 'uses_data' },
      { target: objection, relation: 'builds_on' },
    ]
    const { rows } = await trx.rawQuery(
      `WITH eligible AS NOT MATERIALIZED (${eligible})
       SELECT 1 FROM eligible r
       JOIN attempts a ON a.mission=r.mission AND a.id=? AND a.activity='verify'
       JOIN LATERAL (${objections}) x ON x.pending
       WHERE r.mission=? AND r.oid=? AND r.scope=? AND x.oid=?
         AND r.extension->'metadata'->>'check' IS NOT NULL
         AND a.owner NOT IN (r.owner,x.owner)
         AND NOT EXISTS (
           SELECT 1 FROM publications p WHERE p.mission=r.mission AND p.state='admitted'
             AND p.submission->'record'->'metadata'->>'resolution' IS NOT NULL
             AND p.submission->'record'->'links' @> ?::jsonb)
         AND NOT EXISTS (
           SELECT 1 FROM edges e JOIN contributions v ON (v.mission,v.oid)=(e.mission,e.dependent)
           JOIN edges f ON (f.mission,f.dependent)=(v.mission,v.oid)
           WHERE (e.mission,e.source,e.relation)=(r.mission,x.oid,'builds_on')
             AND f.source=r.oid AND f.relation='uses_data' AND v.disputed
             AND v.extension->'metadata'->>'resolution' IS NOT NULL
             AND (a.owner=v.owner OR EXISTS (
               SELECT 1 FROM moderation_events d WHERE (d.mission,d.oid)=(v.mission,v.oid)
                 AND d.action='disputed' AND d.actor=a.owner)))`,
      [publication.attempt, publication.mission, finding, scope, objection, JSON.stringify(pair)]
    )
    if (!rows.length) throw new SwarmException('invalid_resolution_target', 422)
  }

  // Scored observations can outlive their discovery. Resolve only the
  // result page's shortlisted sources, independently of simulation credit.
  async checklistLinks(mission: string, sources: string[]): Promise<Record<string, string>> {
    if (!sources.length) return {}
    const { rows }: { rows: { source: string; discovery: string }[] } = await db.rawQuery(
      availableObservations + ' AND m.source=ANY(?::text[])',
      [mission, sources]
    )
    return Object.fromEntries(rows.map(({ source, discovery }) => [source, discovery]))
  }

  async submitted(mission: string, limit: number) {
    const { rows } = await db.rawQuery(
      `SELECT count(*)::int AS total FROM (${observations} LIMIT ?) AS tracks`,
      [mission, limit]
    )
    return rows[0].total as number
  }

  async list(mission: string, offset: number) {
    const rows = await this.#read(
      discoveries + ' ORDER BY c.created_at DESC,c.source LIMIT 9 OFFSET ?',
      [mission, offset]
    )
    return {
      items: rows.slice(0, 8).map((r) => this.#summary(r)),
      next: rows.length > 8 ? offset + 8 : null,
    }
  }

  async detail(
    mission: string,
    source: string,
    offset: number,
    check?: CheckName,
    observationOffset = 0
  ): Promise<CandidateDetail> {
    const [row] = await this.#read(
      discoveries + ' AND c.source=(SELECT discovery FROM observations WHERE source=?)',
      [mission, source],
      {
        observationOffset,
        offset,
        check,
      }
    )
    if (!row) throw new SwarmException('unknown_candidate', 404)
    return {
      ...this.#summary(row),
      observations: row.observations.slice(0, 8),
      nextObservations: row.observations.length > 8 ? observationOffset + 8 : null,
      history: row.history.slice(0, 8),
      next: row.history.length > 8 ? offset + 8 : null,
    }
  }

  async checklist(
    mission: string,
    pivot: string,
    offset: number,
    owner: number | undefined
  ): Promise<Checklist> {
    // The pivot varies by reader and mission cursor. Use a separate draw
    // from Explore so refreshing this page never rerolls either suggestion.
    const draw = digest('recheck:' + pivot + ':' + offset)
    const suggest = owner !== undefined && Number.parseInt(draw.slice(0, 8), 16) % 5 === 0
    const sample = suggest
      ? { owner, fraction: Number.parseInt(draw.slice(8, 21), 16) / 2 ** 52 }
      : undefined
    const rows = await this.#read(
      clearCandidates + ' ORDER BY (c.source<?),c.source',
      [mission, pivot],
      {
        skip: Math.ceil((offset * 3) / 8),
        sample,
      }
    )
    const rechecks: Checklist['rechecks'] = []
    const candidate = rows.find((row) => row.recheck)
    if (candidate) {
      const { question: check, supporters } = candidate.totals[0]
      rechecks.push({
        discovery: candidate.source,
        check,
        status: 'corroborated',
        supporters,
        observationCount: candidate.observationCount,
      })
    }
    const openChecks = rows
      .filter((row) => !row.recheck)
      .map((row) => {
        const { source, scope, field, checks: items } = this.#summary(row)
        const pending = row.totals.find((t) => t.pending)?.pending
        return {
          source,
          scope,
          field,
          observationCount: row.observationCount,
          open: items.filter((c) => c.status === 'open').map((c) => c.check),
          supported: items.filter((c) => c.status === 'supported').map((c) => c.check),
          disputed: items.filter((c) => c.status === 'disputed').map((c) => c.check),
          ...(pending ? { pending } : {}),
        }
      })
    return { openChecks, rechecks }
  }

  #summary({
    source,
    scope,
    owner,
    field,
    review,
    observationCount,
    totals,
  }: CandidateRow): Candidate {
    const summary = checks.map((check): Candidate['checks'][number] => {
      const row = totals.find((r) => r.question === check)
      const { reports = 0, supporters = 0, challenges = 0, status = 'open' } = row ?? {}
      return { check, status, reports, supporters, challenges }
    })
    return {
      source,
      scope,
      owner,
      field,
      review,
      observationCount,
      checks: summary,
      ready: !review && summary.every((c) => c.status === 'corroborated'),
    }
  }

  // Group only the selected candidates. History and totals come from one
  // snapshot. Fetch measurement text only for the requested page.
  async #read(
    selection: string,
    bindings: (string | number)[],
    {
      offset,
      observationOffset = 0,
      check,
      skip,
      sample,
    }: {
      offset?: number
      observationOffset?: number
      check?: CheckName
      skip?: number
      sample?: { owner: number; fraction: number }
    } = {}
  ): Promise<CandidateRow[]> {
    const history =
      offset === undefined
        ? ''
        : `,
      ARRAY(SELECT json_build_object('oid',h.oid,'observation',h.observation,'owner',o.handle,'created',h.created_at,
        'check',h.question,'outcome',h.outcome,'method',h.method,'current',h.current,'flagged',h.flagged,
        'excluded',h.excluded,'objection',h.objection,
        'measurement',r.extension->'metadata'->>'measurement')
        FROM findings h
        JOIN contributions r ON (r.mission,r.oid)=(p.mission,h.oid)
        JOIN owners o ON o.id=h.owner
        WHERE h.source=p.source ${check ? 'AND h.question=?' : ''} ORDER BY h.created_at DESC,h.oid DESC LIMIT 9 OFFSET ?) AS history,
      ARRAY(SELECT json_build_object('source',m.source,'owner',m.owner,'field',m.field,
        'scope',m.scope,'review',m.review,'why',m.why)
        FROM members m
        ORDER BY (m.source=p.source) DESC,m.created_at DESC,m.source LIMIT 9 OFFSET ?) AS observations`
    // Evaluate evidence in candidate order. Stop after the requested
    // window of unresolved work instead of grouping the whole mission.
    // If fewer candidates exist, wrap the window back to the beginning.
    // The optional weighted sample is only evaluated on a successful draw.
    const page =
      skip === undefined
        ? 'SELECT * FROM summaries ORDER BY created_at DESC,source'
        : `(SELECT source,scope,owner,field,review,"observationCount",totals,false AS recheck FROM (
             SELECT *,row_number() OVER ()-1 AS pos,count(*) OVER () AS n
             FROM (SELECT * FROM summaries WHERE NOT ready LIMIT ?) work
           ) pending ORDER BY mod(pos+n-mod(?::bigint,n),n) LIMIT 3)
           ${sample ? `UNION ALL (${recheck})` : ''}`
    const { rows } = await db.rawQuery(
      `
      WITH observations AS NOT MATERIALIZED (${observations}),
      eligible AS NOT MATERIALIZED (${eligible}),
      summaries AS (
        SELECT p.source,p.scope,p.owner,p.field,p.review,p."observationCount",p.created_at,t.*
        FROM (${selection}) p CROSS JOIN LATERAL (
          ${assessment}
          SELECT coalesce(array_agg(row_to_json(t) ORDER BY question),'{}') AS totals,
            count(*) FILTER (WHERE status='corroborated')=${checks.length} AS ready
            ${history}
          FROM statuses t
        ) t
      ) ${page}`,
      [
        ...bindings,
        ...(offset === undefined ? [] : [...(check ? [check] : []), offset, observationOffset]),
        ...(skip === undefined ? [] : [skip + 3, skip]),
        ...(sample ? [sample.owner, sample.fraction] : []),
      ]
    )
    return rows
  }
}
