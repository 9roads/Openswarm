import { createHash } from 'node:crypto'
import { inject } from '@adonisjs/core'
import db from '@adonisjs/lucid/services/db'
import type Mission from '#models/mission'
import type { Trx } from '#types/swarm'
import type {
  Bulletin,
  CatalogClaim,
  GraphReport,
  GraphPage,
  JournalEntry,
  JournalFilter,
  PublicClaim,
  VerificationCount,
  Report,
} from '#types/beyond_neptune'
import type { ResearchFile } from '#types/protocol'
import EditorialService from '#services/editorial_service'
import BeyondNeptuneService from './beyond_neptune_service.js'
import { creditedMetrics } from './standards.js'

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

  async progress(m: Mission) {
    return db.transaction(
      async (trx) => {
        const sync = await m.progressSnapshot(trx)
        const totals = await this.mission.progress.totals(m.slug, trx)
        const editions = await this.editor.editions(m, trx, this.mission.editorial, {
          headlineOnly: true,
        })
        const activity = await m.activity(trx)
        const graphRevision = await this.#graphRevision(m, trx)
        const { recent, links, moreReports } = await this.#graphWindow(m, trx, 18)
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
          editions,
          activity,
          graphRevision,
          moreReports,
          recent,
          links,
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

  // A peer may repeat several findings for one claim. Count that agent once
  // overall and once per check, across all pages of visible findings.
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
        GROUP BY GROUPING SETS ((t.claim),(t.claim,t.item))
        HAVING grouping(t.item)=1 OR t.item IS NOT NULL
      `,
      [mission, claims, mission, claims]
    )
    return rows
  }

  async discoveries(m: Mission, { objective, scope, type, q, offset = 0 }: JournalFilter) {
    return db.transaction(
      async (trx) => {
        const sync = await m.progressSnapshot(trx)
        const search = this.#claims(m.slug, trx)
        const focus = objective && !scope && !type && !q
        if (focus && objective === 'planet-nine')
          search.whereRaw("r.credits && ARRAY['candidate','pending']")
        else if (objective)
          search.whereRaw('r.credits && ?::text[]', [[...creditedMetrics[objective]]])
        if (scope) search.where('r.scope', scope)
        if (type) search.where('r.category', type)
        if (q) search.whereRaw("r.document @@ websearch_to_tsquery('english',?)", [q])
        const totals = focus ? await this.mission.progress.totals(m.slug, trx) : null
        const pending: CatalogClaim[] =
          focus && objective !== 'planet-nine' && offset === 0
            ? await this.#claims(m.slug, trx)
                .where('r.status', 'Investigating')
                .where('r.conclusion', objective === 'icy-bodies' ? 'new-tno' : 'dwarf-candidate')
                .where('r.identified', false)
                .orderBy('r.created_at', 'desc')
                .orderBy('r.oid')
                .limit(3)
            : []
        const rows: CatalogClaim[] = await search
          .orderBy('r.created_at', 'desc')
          .orderBy('r.oid')
          .offset(offset)
          .limit(pageSize + 1)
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

  async research(m: Mission, { scope, kind, q, offset = 0 }: JournalFilter) {
    return db.transaction(
      async (trx) => {
        const sync = await m.progressSnapshot(trx)
        // The first page of the archive is already in the board's preview.
        const board =
          !scope && !kind && !q && !offset
            ? {
                ...(await this.#graphWindow(m, trx, 18)),
                graphRevision: await this.#graphRevision(m, trx),
                totals: await this.mission.progress.totals(m.slug, trx),
                highlights: await this.#highlights(m, trx),
              }
            : null
        const search = this.#reports(m.slug, trx)
        if (scope) search.where('r.scope', scope)
        if (kind) search.where('r.kind', kind)
        if (q) search.whereRaw("c.search @@ websearch_to_tsquery('english',?)", [q])
        const rows: Bulletin[] =
          board?.recent ??
          (await search
            .orderBy('r.created_at', 'desc')
            .orderBy('r.oid')
            .offset(offset)
            .limit(pageSize + 1))
        const activity = await m.activity(trx)
        return {
          view: 'research' as const,
          sync,
          activity,
          board,
          scope,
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

  async evidence(m: Mission, oid: string, { offset = 0, backlinks = 0 }: JournalFilter) {
    return db.transaction(
      async (trx) => {
        const sync = await m.progressSnapshot(trx)
        const mission = m.slug
        const row = await this.#reports(mission, trx)
          .where('r.oid', oid)
          .join('latest_evaluations as v', (j) =>
            j.on('v.mission', 'r.mission').on('v.oid', 'r.oid')
          )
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
        if (!row) return { view: 'unavailable' as const, sync }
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
        const assessments: CatalogClaim[] =
          details?.body &&
          ['new-tno', 'dwarf-candidate'].includes(details.conclusion) &&
          details.status === 'Supported' &&
          !details.identified
            ? await this.#claims(mission, trx)
                .where('r.body', details.body)
                .whereRaw("r.credits && ARRAY['icy','dwarf']")
                .whereNot('r.category', details.category)
                .limit(1)
            : []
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
        // Only fetch the time and visit labels for linked observations. Open
        // the original report to see its full measurement or pixel preview.
        const visits =
          details?.category === 'moving-object'
            ? [
                ...new Set([
                  oid,
                  ...upstream.map((s) => s.oid),
                  ...findings.slice(0, 12).flatMap((f) => (f.target ? [f.oid, f.target] : [f.oid])),
                ]),
              ]
            : []
        const { rows: timeline } = visits.length
          ? await trx.rawQuery(
              `
        SELECT * FROM (
          SELECT c.oid, m->>'observatory' AS observatory, m->>'exposure' AS exposure,
            m->>'kind' AS kind, m->>'utcMidpoint' AS midpoint
          FROM contributions c JOIN beyond_public r ON (r.mission,r.oid)=(c.mission,c.oid)
          CROSS JOIN LATERAL jsonb_array_elements(c.extension#>'{input,observation,measurements}') m
          WHERE c.mission=? AND c.oid=ANY(?::text[]) AND r.kind<>'verification'
        ) visits
        ORDER BY left(midpoint,19),rpad(substr(rtrim(midpoint,'Z'),21),9,'0'),exposure,observatory,oid LIMIT 64
      `,
              [mission, visits]
            )
          : { rows: [] }
        const files: ResearchFile[] = row.extension.files ?? []
        const visible = (id: string) => upstream.some((u) => u.oid === id)
        const input = row.extension.input
        const entry: JournalEntry = {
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
          verification: details ? await this.#verification(mission, trx, [oid]) : [],
          upstream,
          downstream,
          related,
          massStudy,
          assessments,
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
        return { view: 'evidence' as const, sync, entry, offset, backlinks }
      },
      { isolationLevel: 'repeatable read' }
    )
  }
}
