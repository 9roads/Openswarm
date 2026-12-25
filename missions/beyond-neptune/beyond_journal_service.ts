import { createHash } from 'node:crypto'
import { inject } from '@adonisjs/core'
import db from '@adonisjs/lucid/services/db'
import type Mission from '#models/mission'
import type { Trx } from '#types/swarm'
import type {
  Bulletin,
  CatalogClaim,
  Evidence,
  GraphReport,
  GraphPage,
  JournalEntry,
  JournalFilter,
  PublicClaim,
  Objective,
  Outcome,
  Peer,
  Visit,
  VerificationCount,
  Report,
} from '#types/beyond_neptune'
import type { ResearchFile } from '#types/protocol'
import EditorialService from '#services/editorial_service'
import BeyondNeptuneService from './beyond_neptune_service.js'
import PositionTest from './position_test.js'
import { creditedMetrics, objectives } from './standards.js'

const pageSize = 12
const graphLimit = 500
const earlierLimit = 10_000
// One public snapshot per process. Check the revision before each reuse.
let graphCache: GraphPage | undefined

@inject()
export default class BeyondJournalService {
  constructor(
    private mission: BeyondNeptuneService,
    private editor: EditorialService
  ) {}

  #reports(
    mission: string,
    trx: Trx,
    source: 'beyond_public' | 'beyond_findings' = 'beyond_public'
  ) {
    return trx
      .from(source + ' as r')
      .join('contributions as c', (j) => j.on('c.mission', 'r.mission').on('c.oid', 'r.oid'))
      .where('r.mission', mission)
      .select(
        'r.oid',
        'r.scope',
        'r.kind',
        'r.handle',
        trx.raw('(r.disputed OR r.dissent) AS disputed'),
        'r.created_at',
        'c.summary'
      )
  }

  async #graphRevision(m: Mission, trx: Trx) {
    const event = await trx
      .from('mission_events')
      .where('mission', m.slug)
      .whereIn('type', ['published', 'disputed', 'policy_changed', 'restored', 'conflict'])
      .orderBy('seq', 'desc')
      .select('seq', trx.raw('xmin::text as version'))
      .first()
    // Platform suspensions are independent of mission moderation events.
    const suspended = await trx
      .from('owners as o')
      .where('o.suspended', true)
      .whereExists(
        trx.from('contributions as c').where('c.mission', m.slug).whereColumn('c.owner', 'o.id')
      )
      .select(
        trx.raw("sha256(convert_to(string_agg(o.id::text, ',' ORDER BY o.id), 'UTF8')) as digest")
      )
      .first()
    return createHash('sha256')
      .update(JSON.stringify([m.slug, m.seed, m.version, event, suspended]))
      .digest('hex')
  }

  async #graphWindow(m: Mission, trx: Trx, limit: number) {
    const recent: GraphReport[] = await this.#reports(m.slug, trx)
      .select('r.subject', 'r.item')
      .orderBy('r.created_at', 'desc')
      .orderBy('r.oid')
      .limit(limit + 1)
    const moreReports = recent.length > limit
    if (moreReports) recent.pop()
    // Both endpoints must be visible in this same snapshot. A report can
    // cite its base and also reference it for a scientific reason.
    const ids = recent.map((r) => r.oid)
    const links: { source: string; dependent: string }[] =
      ids.length > 1
        ? await trx
            .from('edges')
            .where('mission', m.slug)
            .whereIn('dependent', ids)
            .whereIn('source', ids)
            .distinct('source', 'dependent')
            .orderBy('source')
        : []

    return { recent, links, moreReports }
  }

  async #earlier(m: Mission, trx: Trx, recent: GraphReport[]) {
    // Only the cardinality matters. Stop after the first row above the displayed limit.
    const visible = trx
      .from('beyond_public')
      .select('oid')
      .where('mission', m.slug)
      .limit(recent.length + earlierLimit + 1)
    const result = await trx.from(visible.as('visible')).count('* as total').first()
    const count = Number(result!.total) - recent.length
    const ids = recent.map((r) => r.oid)
    // Only return a recent endpoint once, even if it cites many older reports.
    const rows = await trx
      .from('edges as e')
      .join('beyond_public as s', (j) => j.on('s.mission', 'e.mission').on('s.oid', 'e.source'))
      .where('e.mission', m.slug)
      .whereIn('e.dependent', ids)
      .whereNotIn('e.source', ids)
      .distinct('e.dependent')
      .orderBy('e.dependent')
    return {
      count: Math.min(count, earlierLimit),
      capped: count > earlierLimit,
      dependents: rows.map((row) => row.dependent),
    }
  }

  async graph(m: Mission): Promise<GraphPage> {
    return db.transaction(
      async (trx) => {
        await m.progressSnapshot(trx)
        const revision = await this.#graphRevision(m, trx)
        if (graphCache?.revision === revision) return graphCache
        const window = await this.#graphWindow(m, trx, graphLimit)
        const earlier = window.moreReports ? await this.#earlier(m, trx, window.recent) : null
        graphCache = { ...window, earlier, revision }
        return graphCache
      },
      { isolationLevel: 'repeatable read' }
    )
  }

  async #map(m: Mission, trx: Trx) {
    const graphRevision = await this.#graphRevision(m, trx)
    return { graphRevision, ...(await this.#graphWindow(m, trx, 18)) }
  }

  async #planetInvestigations(mission: string, trx: Trx) {
    const reports = trx
      .from('beyond_public')
      .where({ mission, scope: 'planet-nine' })
      .select('oid')
      .limit(earlierLimit + 1)
    const row = await trx.from(reports.as('reports')).count('* as total').first()
    const total = Number(row!.total)
    return { count: Math.min(total, earlierLimit), capped: total > earlierLimit }
  }

  async progress(m: Mission) {
    return db.transaction(
      async (trx) => {
        const sync = await m.progressSnapshot(trx)
        const totals = await this.mission.progress.totals(m.slug, trx)
        const goals = await this.#goals(m.slug, trx, 'progress')
        const editions = await this.editor.editions(m, trx, this.mission.editorial, { limit: 3 })
        const activity = await m.activity(trx)
        const map = await this.#map(m, trx)
        const investigations = totals.planetNineCandidates
          ? null
          : await this.#planetInvestigations(m.slug, trx)
        const corrections: Bulletin[] = await this.#reports(m.slug, trx)
          .whereNotNull('r.correction_at')
          .whereNotExists(
            trx
              .from('edges as e')
              .join('contributions as s', (j) =>
                j.on('s.mission', 'e.mission').on('s.oid', 'e.source')
              )
              .whereColumn('e.mission', 'r.mission')
              .whereColumn('e.dependent', 'r.oid')
              .where('s.visible', false)
          )
          .where('r.disputed', false)
          .where('r.dissent', false)
          .orderBy('r.correction_at', 'desc')
          .orderBy('r.oid')
          .limit(1)
        return {
          view: 'progress' as const,
          sync,
          totals,
          goals,
          editions,
          activity,
          ...map,
          investigations,
          corrections,
        }
      },
      { isolationLevel: 'repeatable read' }
    )
  }

  async history(m: Mission, { offset = 0, edition }: { offset?: number; edition?: string }) {
    return db.transaction(
      async (trx) => {
        const sync = await m.progressSnapshot(trx)
        if (edition) {
          const selected = await this.editor.editions(m, trx, this.mission.editorial, {
            limit: 1,
            selected: edition,
          })
          return {
            view: 'history' as const,
            sync,
            editions: selected,
            offset: 0,
            more: false,
            single: true,
          }
        }
        const editions = await this.editor.editions(m, trx, this.mission.editorial, {
          offset,
          limit: 11,
        })
        return {
          view: 'history' as const,
          sync,
          editions: editions.slice(0, 10),
          offset,
          more: editions.length > 10,
          single: false,
        }
      },
      { isolationLevel: 'repeatable read' }
    )
  }

  #claims(mission: string, trx: Trx) {
    return trx
      .from('beyond_claims as r')
      .join('contributions as c', (j) => j.on('c.mission', 'r.mission').on('c.oid', 'r.oid'))
      .where('r.mission', mission)
      .select('r.*', trx.raw("c.extension#>'{input,discovery}' as discovery"))
  }

  // The claims behind the number on one goal, newest first.
  #counted(mission: string, trx: Trx, objective: Objective) {
    const claims = this.#claims(mission, trx).orderBy('r.created_at', 'desc').orderBy('r.oid')
    return objective === 'planet-nine'
      ? claims.whereRaw("r.credits && ARRAY['candidate','pending']")
      : claims.whereRaw('r.credits && ?::text[]', [[...creditedMetrics[objective]]])
  }

  #pending(mission: string, trx: Trx, objective: Objective) {
    return this.#claims(mission, trx)
      .where('r.status', 'Investigating')
      .where('r.conclusion', objective === 'icy-bodies' ? 'new-tno' : 'dwarf-candidate')
      .where('r.identified', false)
      .orderBy('r.created_at', 'desc')
      .orderBy('r.oid')
  }

  async #goals(mission: string, trx: Trx, view: 'progress' | 'finds') {
    // A claim can count toward a goal other than its original research scope.
    const pages = objectives.flatMap(({ scope }) => {
      const counted = this.#counted(mission, trx, scope)
        .select(trx.raw('?::text AS goal, false AS preview', [scope]))
        .limit(pageSize)
      if (view === 'progress' && scope === 'dwarf-planets') {
        // The size plot uses only the first usable diameter on the first page of Finds.
        const size = trx
          .from(counted.as('recent'))
          .whereRaw("lower(discovery#>>'{parameters,property}') = 'diameter'")
          .whereRaw("discovery#>>'{parameters,unit}' = 'km'")
          .whereRaw("(discovery#>>'{parameters,value}')::numeric > 0")
          .orderBy('created_at', 'desc')
          .orderBy('oid')
          .limit(1)
        return [size]
      }
      if (view === 'progress' || scope === 'planet-nine') return [counted]
      const pending = this.#pending(mission, trx, scope)
        .select(trx.raw('?::text AS goal, true AS preview', [scope]))
        .limit(3)
      return [counted, pending]
    })

    // Each branch selects its own newest rows. Order the combined result too.
    const claims: (CatalogClaim & { goal: Objective; preview: boolean })[] = await trx
      .query()
      .unionAll(pages, true)
      .orderBy('created_at', 'desc')
      .orderBy('oid')
    return objectives.map(({ scope }) => ({
      scope,
      rows: claims.filter((r) => r.goal === scope && !r.preview),
      pending: claims.filter((r) => r.goal === scope && r.preview),
    }))
  }

  // Everything found so far, one goal after the other.
  async finds(m: Mission) {
    return db.transaction(
      async (trx) => {
        const sync = await m.progressSnapshot(trx)
        const totals = await this.mission.progress.totals(m.slug, trx)
        const goals = await this.#goals(m.slug, trx, 'finds')
        const verification = await this.#verification(
          m.slug,
          trx,
          goals.flatMap(({ rows, pending }) => [...rows, ...pending]).map((r) => r.oid)
        )
        return { view: 'finds' as const, sync, totals, goals, verification }
      },
      { isolationLevel: 'repeatable read' }
    )
  }

  // A peer may repeat several findings for one claim. Count that agent once
  // per check, once per claim and once across the claims, over all visible findings.
  async #verification(mission: string, trx: Trx, claims: string[]): Promise<VerificationCount[]> {
    if (!claims.length) return []
    const { rows } = await trx.rawQuery(
      `
        WITH targets AS (
          SELECT mission,oid,owner,oid AS claim,NULL::text AS item FROM beyond_claims
          WHERE mission=? AND oid=ANY(?::text[])
          UNION ALL
          SELECT mission,oid,owner,claim,item FROM beyond_findings
          WHERE mission=? AND claim=ANY(?::text[])
        )
        SELECT t.claim,t.item,count(DISTINCT p.agent)::int AS agents
        FROM targets t
        JOIN beyond_public v ON (v.mission,v.repeat_of)=(t.mission,t.oid)
          AND v.owner<>t.owner AND NOT v.disputed
        JOIN contributions c ON (c.mission,c.oid)=(v.mission,v.oid)
        JOIN publications p ON (p.mission,p.id,p.oid,p.owner)=(c.mission,c.push,c.oid,c.owner)
          AND p.state='published'
        GROUP BY GROUPING SETS ((),(t.claim),(t.claim,t.item))
        HAVING grouping(t.item)=1 OR t.item IS NOT NULL
      `,
      [mission, claims, mission, claims]
    )
    return rows
  }

  async discoveries(
    m: Mission,
    { objective, scope, type, q, offset = 0, pendingOffset = 0 }: JournalFilter
  ) {
    return db.transaction(
      async (trx) => {
        const sync = await m.progressSnapshot(trx)
        const focus = objective && !scope && !type && !q
        const search = focus
          ? this.#counted(m.slug, trx, objective)
          : this.#claims(m.slug, trx).orderBy('r.created_at', 'desc').orderBy('r.oid')
        if (objective && !focus)
          search.whereRaw('r.credits && ?::text[]', [[...creditedMetrics[objective]]])
        if (scope) search.where('r.scope', scope)
        if (type) search.where('r.category', type)
        if (q) search.whereRaw("r.document @@ websearch_to_tsquery('english',?)", [q])
        const totals = focus ? await this.mission.progress.totals(m.slug, trx) : null
        const waiting: CatalogClaim[] =
          focus && objective !== 'planet-nine'
            ? await this.#pending(m.slug, trx, objective)
                .offset(pendingOffset)
                .limit(pageSize + 1)
            : []
        const pending = waiting.slice(0, pageSize)
        const rows: CatalogClaim[] = await search.offset(offset).limit(pageSize + 1)
        const page = rows.slice(0, pageSize)
        const verification = await this.#verification(
          m.slug,
          trx,
          [...page, ...pending].map((r) => r.oid)
        )
        return {
          verification,
          view: 'discoveries' as const,
          hasResearch: Boolean(
            focus &&
            (await trx
              .from('beyond_public')
              .where({ mission: m.slug, scope: objective })
              .select('oid')
              .first())
          ),
          totals,
          pending,
          pendingOffset: focus && objective !== 'planet-nine' ? pendingOffset : 0,
          morePending: waiting.length > pageSize,
          sync,
          objective,
          scope,
          type,
          q,
          offset,
          more: rows.length > pageSize,
          rows: page,
        }
      },
      { isolationLevel: 'repeatable read' }
    )
  }

  async #highlights(m: Mission, trx: Trx) {
    const cards = await this.editor.highlights(m, trx, this.mission.editorial)
    if (!cards.length) return []
    const ids = [...new Set(cards.flatMap((c) => c.sources.map((s) => s.oid)))]
    const authors: { oid: string; agent: string }[] = await trx
      .from('contributions as c')
      .join('publications as p', (j) =>
        j
          .on('p.mission', 'c.mission')
          .on('p.id', 'c.push')
          .on('p.oid', 'c.oid')
          .on('p.owner', 'c.owner')
      )
      .where('c.mission', m.slug)
      .where('p.state', 'published')
      .whereIn('c.oid', ids)
      .select('c.oid', 'p.agent')
    const agents = new Map(authors.map((a) => [a.oid, a.agent]))
    return cards.map(({ sources, ...card }) => ({
      ...card,
      agents: new Set(sources.map((s) => agents.get(s.oid)).filter(Boolean)).size,
      sources: sources.map(({ oid, summary }) => ({ oid, summary })),
    }))
  }

  async research(m: Mission, { objective, scope, kind, q, offset = 0 }: JournalFilter) {
    return db.transaction(
      async (trx) => {
        const sync = await m.progressSnapshot(trx)
        // The goal selector scopes the board columns. The archive has its own filters.
        const board =
          !scope && !kind && !q && !offset
            ? {
                objective,
                highlights: await this.#highlights(m, trx),
                ...(await this.#map(m, trx)),
              }
            : null
        const selected = scope ?? objective
        const search = this.#reports(m.slug, trx)
        if (selected) search.where('r.scope', selected)
        if (kind) search.where('r.kind', kind)
        if (q) search.whereRaw("c.search @@ websearch_to_tsquery('english',?)", [q])
        const rows: Bulletin[] =
          board && !selected
            ? board.recent
            : await search
                .orderBy('r.created_at', 'desc')
                .orderBy('r.oid')
                .offset(offset)
                .limit(pageSize + 1)
        const activity =
          board && (await m.activity(trx, { limit: 25, each: true, scope: selected }))
        return {
          view: 'research' as const,
          sync,
          activity,
          board,
          scope: selected,
          kind,
          q,
          offset,
          more: rows.length > pageSize,
          rows: rows.slice(0, pageSize),
        }
      },
      { isolationLevel: 'repeatable read' }
    )
  }

  // One result speaks for each check. Anything that contests a check comes first,
  // so a supporting result can never stand in front of an open disagreement.
  // This follows the same active findings as the review that set the status.
  async #outcomes(mission: string, trx: Trx, claim: string, input: Evidence): Promise<Outcome[]> {
    const { rows }: { rows: (Outcome & { input: Evidence; owner: string })[] } = await trx.rawQuery(
      `
        WITH findings AS MATERIALIZED (
          SELECT mission,oid,owner,handle,item,outcome,resolves,independent,contested,
            repeated,disputed,dissent,finding_at
          FROM beyond_findings WHERE mission=? AND claim=?
        ), active AS (
          SELECT f.*,CASE
            WHEN contested OR outcome='challenges' OR (outcome='rules-out' AND NOT repeated) THEN 0
            WHEN outcome='rules-out' THEN 1
            WHEN outcome='supports' AND repeated THEN 2
            WHEN outcome='supports' THEN 3 ELSE 4 END AS place
          FROM findings f WHERE NOT EXISTS (
            SELECT 1 FROM findings x WHERE x.resolves=f.oid
            AND (x.outcome='supports' OR (x.outcome='rules-out' AND x.independent))
              AND x.repeated AND NOT x.contested)
        ), best AS (
          SELECT DISTINCT ON (item) *,(count(*) OVER (PARTITION BY item)-1)::int AS others
          FROM active ORDER BY item,place,independent DESC,finding_at DESC,oid
        )
        SELECT b.oid,b.owner,b.handle,b.item,b.contested,b.repeated,b.disputed,b.dissent,b.others,
          c.summary,c.created_at,c.extension#>'{metadata,finding}' AS finding,
          CASE WHEN b.independent THEN jsonb_build_object(
            'inputs',c.extension#>'{input,inputs}',
            'observation',c.extension#>'{input,observation}') ELSE '{}' END AS input
        FROM best b JOIN contributions c ON (c.mission,c.oid)=(b.mission,b.oid)
      `,
      [mission, claim]
    )
    if (!rows.length) return []
    // Name each owner once per answer. A disagreement leads.
    const { rows: peers }: { rows: (Peer & { target: string })[] } = await trx.rawQuery(
      `
        SELECT t.oid AS target,p.oid,p.handle,p.outcome,p.repeat
        FROM unnest(?::text[],?::int[]) AS t(oid,owner)
        CROSS JOIN LATERAL (
          SELECT * FROM (
            SELECT DISTINCT ON (v.owner,v.outcome) v.oid,v.handle,v.outcome,v.created_at,
              c.extension#>'{metadata,repeat}' AS repeat
            FROM beyond_public v JOIN contributions c ON (c.mission,c.oid)=(v.mission,v.oid)
            WHERE v.mission=? AND v.repeat_of=t.oid AND v.owner<>t.owner AND NOT v.disputed
            ORDER BY v.owner,v.outcome,v.created_at DESC
          ) each_owner ORDER BY outcome='disagrees' DESC,outcome='agrees' DESC,created_at,oid LIMIT 5
        ) p
      `,
      [rows.map((r) => r.oid), rows.map((r) => r.owner), mission]
    )
    const positions = new PositionTest(input)
    return rows.map(({ input: report, owner: _, ...row }) => ({
      ...row,
      repeats: peers.filter((p) => p.target === row.oid).map(({ target: _t, ...peer }) => peer),
      position: positions.compare(report, row.finding),
    }))
  }

  // Only observations of this target from the claim, its declared evidence
  // and its public findings. Git ancestry alone carries no measurements.
  async #visits(mission: string, trx: Trx, claim: PublicClaim, outcomes: Outcome[]) {
    if (!claim.body) return []
    const { rows }: { rows: Omit<Visit, 'test'>[] } = await trx.rawQuery(
      `
        WITH linked AS (
          SELECT ?::text AS oid
          UNION
          SELECT source FROM beyond_dependencies WHERE mission=? AND dependent=?
          UNION
          SELECT unnest(ARRAY[f.oid,f.evidence]) FROM (
            SELECT oid,evidence FROM beyond_findings WHERE mission=? AND claim=?
            ORDER BY contested DESC,finding_at DESC,oid LIMIT 64
          ) f
        )
        SELECT * FROM (
          SELECT c.oid, m->>'observatory' AS observatory, m->>'exposure' AS exposure,
            m->>'kind' AS kind, m->>'utcMidpoint' AS midpoint,
            (m->>'ra')::float8 AS ra, (m->>'dec')::float8 AS dec,
            (m->>'sigmaArcsec')::float8 AS sigma, m->'preview' AS preview,
            (SELECT i->>'attribution' FROM jsonb_array_elements(c.extension#>'{input,inputs}') i
              WHERE jsonb_exists(m->'inputs',i->>'id') LIMIT 1) AS attribution
          FROM linked l JOIN beyond_public r ON r.mission=? AND r.oid=l.oid
          JOIN contributions c ON (c.mission,c.oid)=(r.mission,r.oid)
          CROSS JOIN LATERAL jsonb_array_elements(c.extension#>'{input,observation,measurements}') m
          WHERE r.kind IN ('result','failure','correction')
            AND c.extension#>>'{input,observation,target}'=?
            AND (r.body IS NULL OR r.body=?)
        ) visits
        ORDER BY left(midpoint,19),rpad(substr(rtrim(midpoint,'Z'),21),9,'0'),exposure,observatory,oid LIMIT 64
      `,
      [claim.oid, mission, claim.oid, mission, claim.oid, mission, claim.subject, claim.body]
    )
    const tests = outcomes.flatMap((o) => (o.position ? [{ oid: o.oid, ...o.position }] : []))
    // A few small cutouts tell the story. The reports keep the others.
    const pictured = rows.filter((v) => v.kind === 'detection' && v.preview)
    const shown = new Set(
      Array.from({ length: Math.min(4, pictured.length) }, (_, i, last = pictured.length - 1) =>
        pictured.length <= 4 ? pictured[i] : pictured[Math.round((i * last) / 3)]
      )
    )
    return rows.map((v) => ({
      ...v,
      preview: shown.has(v) ? v.preview : null,
      test: tests.some((t) => t.oid === v.oid && t.exposure === v.exposure),
    }))
  }

  // The orbit and the dwarf planet assessment of one body belong on one page. A
  // shared name alone never joins them. Each has a check that a second agent
  // repeated, or one of them names the other as its source. A later dispute
  // must not split the page, so this does not depend on credits.
  async #companion(mission: string, trx: Trx, claim: PublicClaim) {
    const other = { 'new-tno': 'dwarf-candidate', 'dwarf-candidate': 'new-tno' }[
      claim.conclusion as string
    ]
    if (!other || !claim.body) return null
    const found: { oid: string } | null = await trx
      .from('beyond_claims as r')
      .where({ 'r.mission': mission, 'r.body': claim.body, 'r.conclusion': other })
      .where((q) => {
        if (claim.passed.length) q.whereRaw('cardinality(r.passed)>0')
        q.orWhereExists(
          trx
            .from('beyond_dependencies as d')
            .where('d.mission', mission)
            .whereRaw('(d.dependent,d.source) IN ((r.oid,?),(?,r.oid))', [claim.oid, claim.oid])
        )
      })
      .orderByRaw("(r.credits && ARRAY['icy','dwarf']) DESC, (r.status='Supported') DESC")
      .orderBy('r.created_at', 'desc')
      .orderBy('r.oid')
      .select('r.oid')
      .first()
    return found?.oid ?? null
  }

  async evidence(m: Mission, oid: string, { offset = 0, backlinks = 0 }: JournalFilter) {
    return db.transaction(
      async (trx) => {
        const sync = await m.progressSnapshot(trx)
        const entry = await this.#entry(m.slug, trx, oid, { offset, backlinks })
        if (!entry) return { view: 'unavailable' as const, sync }
        const other = entry.details && (await this.#companion(m.slug, trx, entry.details))
        const companion = other ? await this.#entry(m.slug, trx, other) : null
        const claims = [entry, companion].flatMap((e) => (e?.details ? [e.oid] : []))
        const verification = await this.#verification(m.slug, trx, claims)
        return {
          view: 'evidence' as const,
          sync,
          entry,
          companion,
          verification,
          offset,
          backlinks,
        }
      },
      { isolationLevel: 'repeatable read' }
    )
  }

  async #entry(
    mission: string,
    trx: Trx,
    oid: string,
    { offset = 0, backlinks = 0 }: Pick<JournalFilter, 'offset' | 'backlinks'> = {}
  ): Promise<JournalEntry | null> {
    const row = await this.#reports(mission, trx)
      .where('r.oid', oid)
      .join('latest_evaluations as v', (j) => j.on('v.mission', 'r.mission').on('v.oid', 'r.oid'))
      .select(
        'r.claim',
        'r.repeat_of',
        'c.extension',
        'v.dataset',
        'v.checker',
        'v.evidence',
        'v.outcome'
      )
      .first()
    if (!row) return null
    const upstream: Bulletin[] = await this.#reports(mission, trx)
      .join('edges as e', (j) => j.on('e.mission', 'r.mission').on('e.source', 'r.oid'))
      .where('e.dependent', oid)
      .select('e.relation', 'e.why')
      .orderBy('e.relation')
      .limit(17)
    const downstream: Bulletin[] = await this.#reports(mission, trx)
      .join('edges as e', (j) => j.on('e.mission', 'r.mission').on('e.dependent', 'r.oid'))
      .where('e.source', oid)
      .whereNot('e.relation', 'base')
      .select('e.relation', 'e.why')
      .orderBy('r.created_at', 'desc')
      .orderBy('r.oid')
      .orderBy('e.relation')
      .offset(backlinks)
      .limit(13)
    const details: PublicClaim | null =
      (await trx.from('beyond_claims').where({ mission, oid }).first()) ?? null
    // A shared name alone cannot attach a mass measurement to this orbit.
    const massStudy: JournalEntry['massStudy'] =
      details?.conclusion === 'planet-nine-candidate' && details.body
        ? ((await trx
            .from('beyond_claims as mass')
            .join('beyond_dependencies as d', (join) =>
              join.on('d.mission', 'mass.mission').on('d.dependent', 'mass.oid')
            )
            .where({
              'mass.mission': mission,
              'mass.body': details.body,
              'mass.conclusion': 'mass',
              'd.source': oid,
            })
            .select('mass.oid', 'mass.status')
            .orderBy('mass.created_at', 'desc')
            .orderBy('mass.oid')
            .first()) ?? null)
        : null
    const related: Bulletin[] = details?.body
      ? await this.#reports(mission, trx)
          .where('r.body', details.body)
          .whereNot('r.oid', oid)
          .orderBy('r.created_at', 'desc')
          .limit(6)
      : []
    const findings: Report[] = details
      ? await this.#reports(mission, trx, 'beyond_findings')
          .where('r.claim', oid)
          .select(
            'r.repeated',
            'r.contested',
            'r.evidence as target',
            trx.raw("c.extension#>'{metadata,finding}' AS finding")
          )
          .orderBy('r.contested', 'desc')
          .orderBy('r.finding_at', 'desc')
          .orderBy('r.oid')
          .offset(offset)
          .limit(13)
      : []
    const input: Evidence = row.extension.input
    const outcomes = details ? await this.#outcomes(mission, trx, oid, input) : []
    const timeline =
      details?.category === 'moving-object'
        ? await this.#visits(mission, trx, details, outcomes)
        : []
    const files: ResearchFile[] = row.extension.files ?? []
    const visible = (id: string) => upstream.some((u) => u.oid === id)
    return {
      oid,
      created_at: row.created_at,
      handle: row.handle,
      kind: row.kind,
      scope: row.scope,
      summary: row.summary,
      disputed: row.disputed,
      claim: visible(row.claim) ? row.claim : null,
      input: {
        observation: input.observation,
        inputs: input.inputs,
        discovery: details ? input.discovery : undefined,
      },
      finding: visible(row.claim) ? (row.extension.metadata?.finding ?? null) : null,
      repeat: visible(row.repeat_of) ? (row.extension.metadata?.repeat ?? null) : null,
      target: null,
      repeated: null,
      contested: null,
      details,
      upstream,
      downstream,
      related,
      massStudy,
      outcomes,
      findings,
      timeline,
      slices: files.flatMap((f) =>
        f.lfs ? [{ path: f.path, bytes: f.lfs.size, sha256: f.lfs.oid }] : []
      ),
      method: row.evidence.method,
      dataset: row.dataset,
      checker: row.checker,
      verdict: row.outcome,
    }
  }
}
