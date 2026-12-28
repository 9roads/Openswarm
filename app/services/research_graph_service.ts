import db from '@adonisjs/lucid/services/db'
import SwarmException from '#exceptions/swarm_exception'
import BoundPage from '#lib/bound_page'
import type Mission from '#models/mission'
import type { BranchHistory, Comparison, GraphRow, ResearchEdge } from '#types/discovery'
import type { Trx } from '#types/swarm'
import type { GraphInput } from '#validators/discovery'
import { gapProjection, graphProjection, sources } from '../values/discovery_projection.js'

const edgeLimit = 128

export default class ResearchGraphService {
  async overview(m: Mission, offset = 0) {
    // Every visible edge belongs to one page, that of the dependent. Its
    // source may be on another page. Publication bounds citations to 16 + base.
    const { rows }: { rows: GraphRow[] } = await db.rawQuery(
      `WITH page AS MATERIALIZED (
        SELECT oid FROM contributions WHERE mission=? AND visible
        ORDER BY created_at DESC,oid LIMIT 9 OFFSET ?
      )
      SELECT ${graphProjection}, ARRAY(
        SELECT json_build_object('source',l.source,'dependent',l.dependent,'relation',l.relation)
        FROM edges l JOIN contributions s ON (s.mission,s.oid)=(l.mission,l.source)
        WHERE (l.mission,l.dependent)=(c.mission,c.oid) AND s.visible
        ORDER BY l.source,l.relation
      ) AS edges ${sources} AND c.oid IN (SELECT oid FROM page)
      ORDER BY c.created_at DESC,c.oid`,
      [m.slug, offset, m.slug]
    )
    return this.#page(rows, offset)
  }

  #page(rows: GraphRow[], offset: number) {
    const { items, next } = BoundPage.take(rows, offset, 12000)
    const nodes = items.map(({ edges, ...node }) => node)
    return { nodes, edges: items.flatMap((item) => item.edges), next }
  }

  async neighborhood(m: Mission, oid: string, input: GraphInput) {
    const { depth = 1, direction = 'both', relation, offset = 0 } = input
    return db.transaction(
      async (trx) => {
        const root = await trx
          .from('contributions')
          .where({ mission: m.slug, oid, visible: true })
          .select('oid')
          .first()
        if (!root) throw new SwarmException('unknown_contribution', 404)
        const distances = new Map([[oid, 0]])
        const edges = new Map<string, ResearchEdge>()
        let frontier = [oid]
        let truncated = false
        // One batch per hop. Visit each node once, preserving parallel typed
        // links and crossing only visible endpoints in this same snapshot.
        for (let hop = 1; hop <= depth && frontier.length; hop++) {
          const links = await this.#neighbors(trx, m.slug, frontier, direction, relation)
          frontier = []
          for (const link of links) {
            const key = link.source + link.dependent + link.relation
            if (edges.has(key)) continue
            if (edges.size === edgeLimit) {
              truncated = true
              break
            }
            edges.set(key, link)
            for (const id of [link.source, link.dependent]) {
              if (distances.has(id)) continue
              distances.set(id, hop)
              frontier.push(id)
            }
          }
          if (truncated) break
        }
        const ids = [...distances.keys()].slice(offset, offset + 9)
        const { rows }: { rows: GraphRow[] } = await trx.rawQuery(
          `SELECT ${graphProjection} ${sources} AND c.oid=ANY(?::text[])
            ORDER BY array_position(?::text[],c.oid)`,
          [m.slug, ids, ids]
        )
        for (const node of rows) {
          node.depth = distances.get(node.oid)
          node.edges = [...edges.values()].filter((edge) => edge.dependent === node.oid)
        }
        return { root: oid, truncated, ...this.#page(rows, offset) }
      },
      { isolationLevel: 'repeatable read' }
    )
  }

  async #neighbors(
    trx: Trx,
    mission: string,
    frontier: string[],
    direction: GraphInput['direction'],
    relation: GraphInput['relation']
  ): Promise<ResearchEdge[]> {
    // At most edgeLimit previously visited edges can reappear when walking
    // both ways. One more distinct edge than the cap proves truncation.
    const queries = []
    for (const end of ['dependent', 'source']) {
      if (end === 'dependent' && direction === 'descendants') continue
      if (end === 'source' && direction === 'ancestors') continue
      const other = end === 'source' ? 'dependent' : 'source'
      queries.push(`(SELECT l.source,l.dependent,l.relation FROM edges l
        JOIN contributions n ON (n.mission,n.oid)=(l.mission,l.${other}) AND n.visible
        WHERE l.mission=:mission AND l.${end}=f.oid ${relation ? 'AND l.relation=:relation' : ''}
        ORDER BY l.${other},l.relation LIMIT :bound)`)
    }
    const { rows } = await trx.rawQuery(
      `SELECT DISTINCT e.source,e.dependent,e.relation
       FROM unnest(CAST(:frontier AS text[])) f(oid)
       CROSS JOIN LATERAL (${queries.join(' UNION ALL ')}) e
       ORDER BY e.source,e.dependent,e.relation LIMIT :bound`,
      { mission, frontier, ...(relation ? { relation } : {}), bound: edgeLimit + 1 }
    )
    return rows
  }

  async branch(m: Mission, oid: string, offset = 0): Promise<BranchHistory> {
    return db.transaction(
      async (trx) => {
        const anchor = await trx
          .from('contributions as c')
          .leftJoin('contributions as h', (join) =>
            join.on('h.mission', 'c.mission').on('h.oid', 'c.branch').onVal('h.visible', true)
          )
          .where({ 'c.mission': m.slug, 'c.oid': oid, 'c.visible': true })
          .select('h.oid as branch', 'h.summary as hypothesis')
          .first()
        if (!anchor) throw new SwarmException('unknown_contribution', 404)
        // Unanchored reports never form one enormous NULL branch. A hidden
        // hypothesis gives the same single-report view as an absent one.
        const { branch, hypothesis } = anchor
        const target = branch ?? oid
        const member = branch ? 'node.branch=?' : 'node.oid=?'
        const {
          rows: [counts],
        } = await trx.rawQuery(
          `SELECT count(*)::integer AS reports,
            count(*) FILTER (WHERE node.kind='failure')::integer AS failures,
            count(*) FILTER (WHERE node.kind='correction')::integer AS corrections,
            count(*) FILTER (WHERE node.kind='verification')::integer AS verifications,
            count(*) FILTER (WHERE node.disputed)::integer AS disputed,
            (SELECT count(*)::integer FROM edges l WHERE l.mission=? AND l.source=?
              AND l.relation='tests' AND l.tested_at IS NOT NULL) AS tests
           FROM contributions node WHERE node.mission=? AND node.visible AND ${member}`,
          [m.slug, target, m.slug, target]
        )
        const active = await trx
          .from('research_intents')
          .where('mission', m.slug)
          .where(branch ? 'branch' : 'tip', target)
          .select('id', 'tip', 'handle as owner', 'activity', 'intent')
          .orderBy('created_at', 'desc')
          .orderBy('id')
          .limit(5)
        const meta = {
          branch,
          hypothesis,
          counts,
          active: active.slice(0, 4),
          moreActive: active.length > 4,
        }
        const { rows }: { rows: BranchHistory['items'] } = await trx.rawQuery(
          `WITH page AS MATERIALIZED (
             SELECT oid FROM contributions node WHERE node.mission=? AND node.visible AND ${member}
             ORDER BY created_at,oid LIMIT 9 OFFSET ?
           )
           SELECT ${graphProjection},${gapProjection}
           ${sources} AND c.oid IN (SELECT oid FROM page) ORDER BY c.created_at,c.oid`,
          [m.slug, target, offset, m.slug]
        )
        // Preserve room for the first report even with long, escaped intents.
        const first = Buffer.byteLength(JSON.stringify(rows.slice(0, 1)))
        while (meta.active.length && Buffer.byteLength(JSON.stringify(meta)) + first > 12000) {
          meta.active.pop()
          meta.moreActive = true
        }
        const available = 12000 - Buffer.byteLength(JSON.stringify(meta))
        return { ...meta, ...BoundPage.take(rows, offset, available) }
      },
      { isolationLevel: 'repeatable read' }
    )
  }

  async compare(m: Mission, oids: string[], offset = 0) {
    // Fetch all requested records together. Never return a partial comparison
    // when an input is hidden, missing, or belongs to a different mission.
    const { rows }: { rows: Comparison[] } = await db.rawQuery(
      `SELECT ${graphProjection},left(h.summary,160) AS hypothesis,
        e.checker,e.dataset,e.input_digest AS "inputDigest",
        (c.extension->'digests')-'swarm.json'-'manifest' AS inputs,
        e.evidence->>'method' AS "methodDigest",
        left(coalesce(c.extension#>>'{metadata,method}',c.extension#>>'{metadata,finding,method}',
          c.extension#>>'{metadata,repeat,method}',c.extension#>>'{input,discovery,parameters,method}'),160) AS method,
        left(coalesce(c.extension#>>'{metadata,outcome}',c.extension#>>'{metadata,finding,outcome}',
          c.extension#>>'{metadata,repeat,outcome}'),80) AS "declaredOutcome",
        left(c.extension#>>'{metadata,difference}',160) AS difference,
        left(c.extension#>>'{metadata,test}',160) AS test,
        ARRAY(SELECT DISTINCT l.source FROM edges l
          JOIN contributions s ON (s.mission,s.oid)=(l.mission,l.source) AND s.visible
          WHERE (l.mission,l.dependent)=(c.mission,c.oid) ORDER BY l.source) AS sources,
        ARRAY(SELECT json_build_object('oid',l.dependent,'relation',l.relation,'summary',left(d.summary,80))
          FROM edges l JOIN contributions d ON (d.mission,d.oid)=(l.mission,l.dependent) AND d.visible
          WHERE (l.mission,l.source)=(c.mission,c.oid) AND l.relation IN ('refutes','corrects','verifies')
          ORDER BY l.relation='verifies',d.created_at DESC,l.dependent,l.relation LIMIT 4) AS reviews
       ${sources} AND c.oid=ANY(?::text[]) ORDER BY array_position(?::text[],c.oid)`,
      [m.slug, oids, oids]
    )
    if (rows.length !== oids.length) throw new SwarmException('unknown_contribution', 404)
    const seen = new Set<string>()
    const shared = new Set<string>()
    for (const row of rows) {
      row.moreReviews = row.reviews.length > 3
      if (row.moreReviews) row.reviews.pop()
      for (const id of row.sources) {
        if (seen.has(id)) shared.add(id)
        seen.add(id)
      }
    }
    const sharedSources = [...shared]
    const budget = 12000 - Buffer.byteLength(JSON.stringify(sharedSources))
    return { sharedSources, ...BoundPage.take(rows.slice(offset), offset, budget) }
  }
}
