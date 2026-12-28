import CheckSelection from './check_selection.js'
import BeyondReviewService from './beyond_review_service.js'
import { digest } from '#lib/protocol'
import db from '@adonisjs/lucid/services/db'
import type { Published, Trx } from '#types/swarm'
import type { Checklist } from '#types/discovery'
import type { PublicClaim, BeyondTotals, CheckSignals } from './types/research.js'
import type { Claim, Evidence, Finding, Repeat } from './types/research.js'
import { creditedMetrics, checklistVersions, standards } from './standards.js'
import Exposure from './exposure.js'

export default class BeyondProgress extends BeyondReviewService {
  // All inputs here are already admitted. Exact Verify carries the original
  // input tree, but contributes just a repeat, never an object or another visit.
  async index(batch: Published[], trx: Trx) {
    const dependencies: { mission: string; dependent: string; source: string }[] = []
    const reports = batch.map(
      ({ mission: { slug: mission }, oid, record, input, owner, digests }) => {
        const data = input as Evidence
        const verification = record.types.includes('verification')
        const claim = !verification ? data.discovery : undefined
        const report = record.metadata?.finding ? (record.metadata as Finding) : undefined
        const test = report?.finding
        const peer = verification ? (record.metadata as Repeat).repeat : undefined
        for (const source of claim?.dependencies ?? [])
          dependencies.push({ mission, dependent: oid, source })
        const body = claim && 'body' in claim.parameters ? claim.parameters.body : null
        const exposures = verification
          ? []
          : (data.observation?.measurements
              .filter((m) => m.kind === 'detection' || m.kind === 'upper-limit')
              .map((m) => new Exposure(m, data.inputs ?? []).key) ?? [])
        const submittedAt = trx.raw(
          '(SELECT created_at FROM contributions WHERE mission=? AND oid=?)',
          [mission, oid]
        )
        return {
          mission,
          oid,
          claim: claim ? oid : (report?.discovery ?? null),
          evidence: report?.evidence ?? null,
          resolves: report?.resolves ?? null,
          repeat_of: verification ? record.links[0].target : null,
          version: claim ? (checklistVersions[claim.conclusion] ?? 1) : 1,
          category: claim?.type ?? null,
          conclusion: claim?.conclusion ?? null,
          subject: claim?.subject ?? null,
          body,
          identity: claim?.type === 'moving-object' ? claim.parameters.match : null,
          requirements: claim ? [...standards[claim.conclusion].items] : [],
          item: test?.item ?? null,
          outcome: test?.outcome ?? peer?.outcome ?? null,
          independent: Boolean(test?.independent),
          viable: claim ? this.#viable(claim) : false,
          exposures,
          finding_at: test ? submittedAt : null,
          correction_at:
            record.types.includes('correction') ||
            record.types.includes('dispute') ||
            test?.outcome === 'challenges' ||
            test?.outcome === 'rules-out' ||
            peer?.outcome === 'disagrees'
              ? submittedAt
              : null,
          content_key: digest(owner + ':' + digests.manifest),
          document: claim
            ? trx.raw("to_tsvector('english',?)", [
                record.summary + ' ' + claim.subject + ' ' + claim.claim,
              ])
            : null,
          survivors: claim?.type === 'search-limit' ? claim.parameters.survivors : null,
        }
      }
    )
    await trx.table('beyond_reports').multiInsert(reports).onConflict(['mission', 'oid']).ignore()
    if (dependencies.length)
      await trx
        .table('beyond_dependencies')
        .multiInsert(dependencies)
        .onConflict(['mission', 'dependent', 'source'])
        .ignore()
  }

  #viable(claim: Claim) {
    if (claim.type === 'moving-object') {
      const { match, association } = claim.parameters
      if (claim.conclusion === 'position') return true
      if (association === 'unresolved' || match === 'unresolved') return false
      return claim.conclusion !== 'planet-nine-candidate' || match === 'none'
    }
    if (claim.type === 'physical-characterization' && claim.conclusion === 'dwarf-candidate') {
      const { component, criteria, candidacy } = claim.parameters
      return (
        component === 'primary' &&
        !!candidacy &&
        !!criteria &&
        criteria.solarOrbit.outcome === 'consistent' &&
        Object.values(criteria).every((c) => c.outcome !== 'excluded') &&
        [criteria.notSatellite, criteria.uncleared, criteria.equilibrium].some(
          (c) => c.outcome === 'consistent'
        )
      )
    }
    if (claim.type === 'search-limit') {
      const { usable, survivors, efficiency } = claim.parameters
      return usable > 0 && (claim.conclusion !== 'exclusion' || (survivors === 0 && efficiency > 0))
    }
    return true
  }

  async totals(mission: string, trx?: Trx): Promise<BeyondTotals> {
    const {
      rows: [{ counts, searching, first, last }],
    }: {
      rows: {
        counts: Record<string, number>
        searching: boolean
        first: string | null
        last: string | null
      }[]
    } = await (trx ?? db).rawQuery(
      `
        SELECT min(day) AS first,max(day) AS last,
          -- Planet Nine keeps every direct claim for comparison. Only multiple
          -- supported claims can require deduplication by body on the card.
          (SELECT coalesce(jsonb_object_agg(metric,
            CASE WHEN metric='candidate' AND amount>1 THEN (
              SELECT count(DISTINCT r.body) FROM beyond_reports r
              WHERE r.mission=c.mission AND r.category='moving-object'
                AND r.credits @> ARRAY['candidate']
            ) ELSE amount END),'{}') FROM beyond_counts c WHERE c.mission=?) AS counts,
          EXISTS (SELECT 1 FROM research_intents WHERE mission=? AND scope='planet-nine') AS searching
        FROM beyond_nights WHERE mission=?
      `,
      [mission, mission, mission]
    )
    let planetNine = 'No searches reported'
    if (counts.candidate) planetNine = 'Model-compatible candidate'
    else if (counts.pending) planetNine = 'Candidate under investigation'
    else if (searching) planetNine = 'Searching'
    else if (counts.survivors) planetNine = 'Search under review'
    else if (counts.limits) planetNine = 'No candidate reported'
    else if (counts.searches) planetNine = 'Search under review'
    return {
      icyBodies: counts.icy ?? 0,
      dwarfPlanets: counts.dwarf ?? 0,
      planetNineCandidates: counts.candidate ?? 0,
      planetNineInvestigating: counts.pending ?? 0,
      unresolved: counts.unresolved ?? 0,
      searchLimits: counts.limits ?? 0,
      orbitTests: counts.orbits ?? 0,
      hasPlanetEvidence: creditedMetrics['planet-nine'].some((metric) => counts[metric] > 0),
      planetNine,
      exposures: counts.visits ?? 0,
      algorithms: counts.algorithms ?? 0,
      observationReports: counts.observations ?? 0,
      completedInvestigations: counts.completed ?? 0,
      testedHypotheses: counts.tested ?? 0,
      nights: counts.nights ?? 0,
      spanDays: first && last ? (Date.parse(last) - Date.parse(first)) / 86400000 + 1 : 0,
      ruledOut: counts.ruledOut ?? 0,
      hypotheses: counts.hypotheses ?? 0,
      reproductions: counts.reproductions ?? 0,
    }
  }

  async read(mission: string) {
    const objectives = await this.totals(mission)
    const { exposures, nights, algorithms } = objectives
    const observations = { exposures, nights, algorithms }
    return { candidates: objectives.icyBodies, objectives, observations }
  }

  async refresh() {
    // Decisions are updated at write time. Reconciliation has no extra work.
  }

  async review(mission: string, oid: string) {
    // Look up the exact revision under review, including when inspecting a
    // finding or a peer's repeat. Hidden sources cannot supply a claim ID.
    const {
      rows: [r],
    }: { rows: PublicClaim[] } = await db.rawQuery(
      `SELECT c.* FROM beyond_public r
       LEFT JOIN beyond_public p ON (p.mission,p.oid)=(r.mission,r.repeat_of)
       JOIN beyond_claims c ON (c.mission,c.oid)=(r.mission,coalesce(r.claim,p.claim))
       WHERE r.mission=? AND r.oid=?`,
      [mission, oid]
    )
    if (!r) return undefined
    return {
      source: r.oid,
      type: r.category,
      conclusion: r.conclusion,
      version: r.version,
      status: r.status,
      required: r.requirements,
      supported: r.passed.filter((id) => !r.conflicts.includes(id)),
      awaitingRepeat: r.waiting,
      contested: r.conflicts,
      refuted: r.refuted,
      dissent: r.dissent,
      independentTest: r.independent_test,
      blocked: r.blocked,
    }
  }

  // Scan two short ranges of the open-claim index. Aggregate attention only
  // for that window, including verification attempts based on its findings.
  async #suggestions(mission: string, pivot: string, owner?: number) {
    const { rows }: { rows: (PublicClaim & { signals: CheckSignals })[] } = await db.rawQuery(
      `WITH pool AS MATERIALIZED (
        SELECT * FROM (
          (SELECT 0 AS part,p.* FROM beyond_reports r
           CROSS JOIN LATERAL (
             SELECT * FROM beyond_claims WHERE mission=:mission AND oid=r.oid LIMIT 1
           ) p WHERE r.mission=:mission AND r.category IS NOT NULL AND r.status IN ('Investigating','Disputed')
             AND r.oid>=:pivot ORDER BY r.oid LIMIT :take)
          UNION ALL
          (SELECT 1 AS part,p.* FROM beyond_reports r
           CROSS JOIN LATERAL (
             SELECT * FROM beyond_claims WHERE mission=:mission AND oid=r.oid LIMIT 1
           ) p WHERE r.mission=:mission AND r.category IS NOT NULL AND r.status IN ('Investigating','Disputed')
             AND r.oid<:pivot ORDER BY r.oid LIMIT :take)
        ) ranges ORDER BY part,oid LIMIT :take
      ), live AS MATERIALIZED (
        SELECT id,unnest(ARRAY[base,tip]) AS oid FROM attempts
        WHERE mission=:mission AND outcome='active' AND expires_at>statement_timestamp()
      ), matches AS MATERIALIZED (
        -- Look up live endpoints by ID instead of enumerating each claim's history.
        SELECT r.claim,a.oid,a.id FROM live a
        CROSS JOIN LATERAL (
          SELECT claim FROM beyond_reports WHERE mission=:mission AND oid=a.oid LIMIT 1
        ) r JOIN pool p ON p.oid=r.claim
      ), busy AS (
        SELECT m.claim,count(DISTINCT m.id)::int AS active FROM matches m
        CROSS JOIN LATERAL (
          SELECT 1 FROM research_intents WHERE mission=:mission AND id=m.id LIMIT 1
        ) eligible CROSS JOIN LATERAL (
          SELECT 1 FROM beyond_public WHERE mission=:mission AND oid=m.oid LIMIT 1
        ) visible GROUP BY m.claim
      )
      SELECT p.*,json_build_object(
        'oid', p.oid,
        'near', p.viable AND NOT p.blocked AND p.status='Investigating'
          AND cardinality(p.passed)>=cardinality(p.requirements)-1,
        'waiting', cardinality(p.waiting)>0,
        'disputed', p.status='Disputed',
        'active', coalesce(b.active,0),
        'idleDays', greatest(0,extract(epoch FROM statement_timestamp()-coalesce(f.latest,p.created_at))/86400),
        'fresh', coalesce(f.latest>statement_timestamp()-interval '2 days' AND NOT f.stalled,false),
        'inconclusive', coalesce(f.stalled,false),
        'familiar', coalesce(p.owner=:owner OR f.familiar,false)
      ) AS signals
      FROM pool p LEFT JOIN busy b ON b.claim=p.oid
      CROSS JOIN LATERAL (
        SELECT max(t.finding_at) AS latest, bool_or(t.owner=:owner) AS familiar,
          (array_agg(t.outcome ORDER BY t.finding_at DESC,t.oid))[1]='inconclusive' AS stalled
        FROM (
          SELECT oid,owner,finding_at,outcome FROM beyond_findings
          WHERE mission=:mission AND claim=p.oid ORDER BY finding_at DESC,oid LIMIT 4
        ) t
      ) f`,
      { mission, pivot, owner: owner ?? null, take: CheckSelection.window }
    )
    const lookup = new Map(rows.map((r) => [r.oid, r]))
    const picks = new CheckSelection(pivot).select(rows.map((r) => r.signals))
    return { rows: picks.map((r) => lookup.get(r.oid)!), available: rows.length }
  }

  async checklist(
    mission: string,
    pivot: string,
    _offset: number,
    owner?: number,
    checks?: string
  ): Promise<Checklist> {
    const [after, ...excluded] = checks?.split('.') ?? []
    const { rows, available } = checks
      ? await this.#browse(mission, after, excluded)
      : await this.#suggestions(mission, pivot, owner)
    const openChecks = rows.map((r) => ({
      source: r.oid,
      scope: r.scope,
      field: r.subject,
      type: r.category,
      conclusion: r.conclusion,
      version: r.version,
      status: r.status,
      awaitingRepeat: r.waiting,
      observationCount: r.exposures.length,
      open: r.requirements.filter(
        (key) => !r.passed.includes(key) && !r.conflicts.includes(key) && !r.refuted.includes(key)
      ),
      supported: r.passed.filter((id) => !r.conflicts.includes(id)),
      disputed: r.conflicts,
    }))
    return {
      openChecks,
      // Board size limits can remove trailing rows. Seek from the last row
      // actually sent, retaining only the out-of-order preview IDs.
      get nextChecks() {
        if (openChecks.length >= available) return null
        return checks
          ? [openChecks.at(-1)!.source, ...excluded].join('.')
          : ['start', ...openChecks.map((c) => c.source)].join('.')
      },
      rechecks: [],
    }
  }

  async #browse(mission: string, after: string, excluded: string[]) {
    const rows: PublicClaim[] = await db
      .from('beyond_claims')
      .where('mission', mission)
      .whereIn('status', ['Investigating', 'Disputed'])
      .where('oid', '>', after === 'start' ? '' : after)
      .whereNotIn('oid', excluded)
      .orderBy('oid')
      .limit(CheckSelection.size + 1)
    return { rows: rows.slice(0, CheckSelection.size), available: rows.length }
  }
}
