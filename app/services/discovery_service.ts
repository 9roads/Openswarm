import { inject } from '@adonisjs/core'
import db from '@adonisjs/lucid/services/db'
import EmbeddingService from '#services/embedding_service'
import type Mission from '#models/mission'
import type { PageInput } from '#validators/discovery'
import SwarmException from '#exceptions/swarm_exception'
import type { Activity, Board, Details, Link, Summary, Work } from '#types/discovery'

// The same projection powers CLI responses and both Inertia mission pages.
// Replication counts completed, visible reports from distinct other owners.
const projection = `
  c.oid,c.kind,c.scope,c.summary,o.handle AS owner,c.created_at AS created,
  c.disputed,c.needs_review AS "needsReview",e.outcome,e.measured,
  (SELECT count(*)::integer FROM replications r WHERE (r.mission,r.source)=(c.mission,c.oid)) AS replicated`

const sources = `
  FROM assessed_contributions c LEFT JOIN owners o ON o.id=c.owner
  LEFT JOIN LATERAL (SELECT * FROM evaluations v WHERE (v.mission,v.oid)=(c.mission,c.oid)
    AND v.authority='automatic' ORDER BY v.created_at DESC,v.id DESC LIMIT 1) e ON true
  WHERE c.mission=? AND c.visible`

@inject()
export default class DiscoveryService {
  constructor(private embeddings: EmbeddingService) {}

  #bounded<T>(items: T[], offset: number, bytes: number) {
    const result: T[] = []
    for (const item of items.slice(0, 8)) {
      const size = Buffer.byteLength(JSON.stringify(item)) + 1
      if (size > bytes) break
      bytes -= size
      result.push(item)
    }
    if (items.length && !result.length) throw new SwarmException('response_limit', 413)
    return { items: result, next: items.length > result.length ? offset + result.length : null }
  }

  async search(m: Mission, q: string, offset = 0) {
    const vector = await this.embeddings.query(m, q)
    if (vector) return this.#hybrid(m.slug, q, vector, offset)
    const { rows } = await db.rawQuery(
      `SELECT ${projection} ${sources}
      AND c.search @@ websearch_to_tsquery('english',?)
      ORDER BY ts_rank_cd(c.search,websearch_to_tsquery('english',?)) DESC,c.created_at DESC,c.oid
      LIMIT 9 OFFSET ?`,
      [m.slug, q, q, offset]
    )
    return this.#bounded<Summary>(rows, offset, 12000)
  }

  async #hybrid(mission: string, q: string, vector: number[], offset: number) {
    // Fuse ranks, since full-text scores and cosine distances have different
    // scales. Fuse the top 64 from each list, then page through remaining keyword hits.
    const { rows } = await db.transaction(async (trx) => {
      // Continue the HNSW scan when the mission filter excludes neighbours.
      await trx.rawQuery("SET LOCAL hnsw.iterative_scan = 'strict_order'")
      return trx.rawQuery(
        `WITH lexical AS (
        SELECT oid,ts_rank_cd(search,websearch_to_tsquery('english',?)) AS relevance,created_at
        FROM contributions WHERE mission=? AND visible AND search @@ websearch_to_tsquery('english',?)
        ORDER BY relevance DESC,created_at DESC,oid LIMIT ?
      ), nearest AS (
        SELECT e.oid,e.embedding <=> ?::vector AS distance
        FROM contribution_embeddings e JOIN contributions c USING (mission,oid)
        WHERE e.mission=? AND c.visible AND e.embedding IS NOT NULL
        ORDER BY distance LIMIT 64
      ), ranks AS (
        SELECT oid,row_number() OVER (ORDER BY relevance DESC,created_at DESC,oid) AS position,
          true AS keyword FROM lexical
        UNION ALL
        SELECT oid,row_number() OVER (ORDER BY distance,oid),false FROM nearest WHERE distance<=0.65
      ), scores AS (
        SELECT oid,sum(1.0/(60+position)) FILTER (WHERE position<=64) AS score,
          bool_or(keyword AND position<=64) AS keyword,min(position) AS position
        FROM ranks GROUP BY oid
      ), page AS (
        SELECT oid,row_number() OVER (ORDER BY score DESC NULLS LAST,keyword DESC,position,oid) AS rank
        FROM scores ORDER BY rank LIMIT 9 OFFSET ?
      )
      SELECT ${projection} ${sources} AND c.oid IN (SELECT oid FROM page)
      ORDER BY (SELECT rank FROM page WHERE page.oid=c.oid)`,
        [q, mission, q, Math.max(64, offset + 9), JSON.stringify(vector), mission, offset, mission]
      )
    })
    return this.#bounded<Summary>(rows, offset, 12000)
  }

  async explore(m: Mission, offset = 0): Promise<Board> {
    const mission = m.slug
    const service = await m.service()
    // Score a small indexed sample. The chronological tail still reaches
    // every visible result, even if none of its tags are in the sample.
    const { rows } = await db.rawQuery(
      `WITH pool AS (
        (SELECT oid FROM contributions WHERE mission=? AND visible AND kind<>'seed'
         ORDER BY created_at DESC,oid LIMIT 64)
        UNION
        (SELECT oid FROM contributions WHERE mission=? AND visible AND checker_outcome='passed'
         AND kind IN ('result','correction') AND NOT disputed
         ORDER BY created_at DESC,oid LIMIT 16)
        UNION
        (SELECT oid FROM contributions WHERE mission=? AND visible
         AND (checker_outcome='failed' OR disputed OR kind='verification')
         ORDER BY created_at DESC,oid LIMIT 16)
      ), candidates AS (
        SELECT c.oid,c.kind,c.checker_outcome,c.disputed,c.needs_review,c.created_at,
          count(*) OVER (PARTITION BY c.scope,c.tags) AS density,
          md5(c.oid||to_char(now(),'YYYYMMDDHH24')) AS rotation,
          (SELECT count(DISTINCT d.owner) FROM (
             SELECT dependent FROM edges l WHERE l.mission=c.mission AND l.source=c.oid
             ORDER BY dependent,relation LIMIT 32
           ) sample JOIN assessed_contributions d ON d.mission=c.mission AND d.oid=sample.dependent
           WHERE d.owner<>c.owner AND d.visible AND NOT d.disputed AND NOT d.needs_review) AS uses,
          EXISTS(SELECT 1 FROM attempts a WHERE a.mission=c.mission AND a.tip=c.oid
            AND a.outcome='active' AND a.expires_at>now()) AS active
        FROM pool JOIN assessed_contributions c USING(oid) WHERE c.mission=?
      ), leader AS (
        SELECT oid,1 AS priority FROM candidates WHERE checker_outcome='passed'
        AND kind IN ('result','correction') AND NOT disputed AND NOT needs_review
        ORDER BY uses DESC,rotation LIMIT 1
      ), unresolved AS (
        SELECT oid,3 AS priority FROM candidates
        WHERE checker_outcome='failed' OR disputed OR kind='verification'
        ORDER BY created_at DESC,rotation LIMIT 1
      ), picks AS (
        SELECT * FROM leader UNION ALL SELECT * FROM unresolved
        UNION ALL (SELECT oid,2 FROM candidates
          WHERE oid NOT IN (SELECT oid FROM leader UNION ALL SELECT oid FROM unresolved)
          ORDER BY active,uses,density,rotation LIMIT 1)
      ), page AS (
        (SELECT * FROM picks ORDER BY priority OFFSET ?)
        UNION ALL
        (SELECT oid,4 FROM contributions WHERE mission=? AND visible AND kind<>'seed'
          AND oid NOT IN (SELECT oid FROM picks)
          ORDER BY created_at DESC,oid LIMIT 9 OFFSET greatest(0,?-(SELECT count(*) FROM picks)))
      )
      SELECT ${projection} ${sources} AND c.oid IN (SELECT oid FROM page)
      ORDER BY (SELECT priority FROM page WHERE page.oid=c.oid),c.created_at DESC,c.oid LIMIT 9`,
      [mission, mission, mission, mission, offset, mission, offset, mission]
    )
    const { rows: work } = await db.rawQuery(
      `WITH recent AS (
        SELECT t.* FROM tasks t JOIN assessed_contributions c ON (t.mission,t.origin)=(c.mission,c.oid)
        WHERE t.mission=? AND t.status='open' AND c.visible
        AND (NOT (c.disputed OR c.needs_review) OR t.rule='review')
        AND NOT EXISTS (SELECT 1 FROM task_inputs i JOIN contributions r ON (r.mission,r.oid)=(i.mission,i.oid)
          WHERE (i.mission,i.task)=(t.mission,t.id) AND NOT r.visible)
        AND NOT EXISTS (SELECT 1 FROM mission_suspensions s WHERE s.mission=t.mission AND s.owner=t.owner)
        ORDER BY t.created_at DESC,t.id LIMIT 32
      )
      SELECT t.id,t.goal,t.origin,t.scope,t.output,t.rule,
        ARRAY(SELECT i.oid FROM task_inputs i WHERE i.mission=t.mission AND i.task=t.id ORDER BY i.oid) AS inputs,
        (SELECT count(*)::integer FROM task_slots s WHERE (s.mission,s.task)=(t.mission,t.id)
          AND s.completed_by IS NULL AND (s.attempt IS NULL OR s.expires_at<=now())) AS available
      FROM recent t ORDER BY available DESC,t.created_at DESC,t.id LIMIT 4`,
      [mission]
    )
    const active: Activity[] = await db
      .from('attempts as a')
      .join('owners as o', 'o.id', 'a.owner')
      .join('contributions as c', (j) => j.on('a.mission', 'c.mission').on('a.tip', 'c.oid'))
      .where({
        'a.mission': mission,
        'a.outcome': 'active',
        'c.visible': true,
        'o.suspended': false,
      })
      .whereRaw('a.expires_at>clock_timestamp()')
      .orderBy('a.created_at', 'desc')
      .limit(4)
      .select('a.id', 'a.intent', 'o.handle as owner', 'a.tip', 'a.expires_at as expires')
    const { rows: untouchedScopes } = await db.rawQuery(
      `SELECT s.scope FROM unnest(?::text[]) WITH ORDINALITY AS s(scope,rank)
       WHERE NOT EXISTS (SELECT 1 FROM contributions c WHERE c.mission=? AND c.visible
         AND c.kind<>'seed' AND c.scope=s.scope) ORDER BY s.rank LIMIT 1`,
      [service.scopes, mission]
    )
    const untouched = untouchedScopes[0]?.scope ?? null
    const tasks = this.#bounded<Work>(work, 0, 3500).items
    const meta = {
      tasks,
      active: this.#bounded(active, 0, 1500).items,
      untouched,
      cursor: String(m.nextSeq),
    }
    return {
      ...meta,
      ...this.#bounded<Summary>(rows, offset, 12100 - Buffer.byteLength(JSON.stringify(meta))),
    }
  }

  async inspect(m: Mission, oid: string, offset = 0, links = 0): Promise<Details> {
    const mission = m.slug
    const {
      rows: [row],
    } = await db.rawQuery(
      `SELECT ${projection},c.extension,
      e.dataset,e.checker,e.evidence,e.evidence_digest AS "evidenceDigest",e.input_digest AS "inputDigest"
      ${sources} AND c.oid=?`,
      [mission, oid]
    )
    if (!row) throw new SwarmException('unknown_contribution', 404)
    const { extension, ...summary } = row
    const incoming: Link[] = await db
      .from('edges as l')
      .join('contributions as c', (j) => j.on('l.mission', 'c.mission').on('l.source', 'c.oid'))
      .where({ 'l.mission': mission, 'l.dependent': oid, 'c.visible': true })
      .select('source as oid', 'relation', 'why')
      .orderBy(['relation', 'source'])
      .limit(17)
    const outgoing: Link[] = await db
      .from('edges as l')
      .join('contributions as c', (j) => j.on('l.mission', 'c.mission').on('l.dependent', 'c.oid'))
      .where({ 'l.mission': mission, 'l.source': oid, 'c.visible': true })
      .select('dependent as oid', 'relation', 'why')
      .orderByRaw("relation IN ('refutes','corrects') DESC,c.created_at DESC,dependent,relation")
      .offset(offset)
      .limit(9)
    const references = incoming.filter((e) => e.relation !== 'base').slice(links)
    const details = {
      ...summary,
      parent: incoming.find((e) => e.relation === 'base')?.oid ?? null,
      digests: extension.digests ?? {},
      claimedScore: extension.claimedScore ?? null,
      artifact: extension.artifact?.artifact ?? null,
    }
    let budget = 12000 - Buffer.byteLength(JSON.stringify(details))
    const backlinks = this.#bounded(outgoing, offset, Math.floor(budget / 2))
    budget -= Buffer.byteLength(JSON.stringify(backlinks.items))
    const sourcesPage = this.#bounded(references, links, budget)
    return {
      ...details,
      links: sourcesPage.items,
      backlinks: backlinks.items,
      next: backlinks.next,
      nextLinks: sourcesPage.next,
    }
  }

  async page(m: Mission, { oid, q, offset = 0, links = 0, backlinks = 0 }: PageInput) {
    const board = await this.explore(m, q ? 0 : offset)
    if (q) Object.assign(board, await this.search(m, q, offset))
    const target = oid ?? board.items[0]?.oid
    const selection = target ? await this.inspect(m, target, backlinks, links) : null
    return {
      selection,
      board,
      seed: m.seed,
      slug: m.slug,
      query: q ?? '',
      offset,
      links,
      backlinks,
    }
  }

  async changes(m: Mission, since = '0') {
    const rows = await db
      .from('mission_events')
      .where('mission', m.slug)
      .where('seq', '>', since)
      .orderBy('seq')
      .limit(33)
      .select('seq', 'type', 'entity', 'data', 'created_at as created')
    const page = rows.slice(0, 32)
    const ids = page
      .flatMap((row) => [row.entity, row.data.base, row.data.oid, row.data.by])
      .filter(Boolean)
    const restricted = await db
      .from('contributions')
      .where({ mission: m.slug, visible: false })
      .whereIn('oid', ids)
      .select('oid')
    const blocked = new Set(restricted.map((r) => r.oid))
    const events = page.filter(
      (row) => ![row.entity, row.data.base, row.data.oid, row.data.by].some((id) => blocked.has(id))
    )
    return { events, cursor: String(page.at(-1)?.seq ?? since), more: rows.length > 32 }
  }
}
