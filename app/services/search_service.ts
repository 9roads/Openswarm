import { inject } from '@adonisjs/core'
import db from '@adonisjs/lucid/services/db'
import BoundPage from '#lib/bound_page'
import { gapProjection, gaps, researchProjection, sources } from '../values/discovery_projection.js'
import EmbeddingService from '#services/embedding_service'
import type Mission from '#models/mission'
import type { ResearchGap, SearchResult } from '#types/discovery'
import type { SearchInput } from '#validators/discovery'

// Reciprocal rank fusion, followed by any remaining full-text results.
const hybrid = `
  WITH lexical AS (
    SELECT oid,ts_rank_cd(search,websearch_to_tsquery('english',?)) AS relevance,created_at
    FROM eligible WHERE search @@ websearch_to_tsquery('english',?)
    ORDER BY relevance DESC,created_at DESC,oid LIMIT ?
  ), ranks AS (
    SELECT oid,row_number() OVER (ORDER BY relevance DESC,created_at DESC,oid) AS position,
      true AS keyword FROM lexical
    UNION ALL
    SELECT oid,row_number() OVER (ORDER BY distance,oid),false FROM nearest WHERE distance<=0.65
  ), scores AS (
    SELECT oid,sum(1.0/(60+position)) FILTER (WHERE position<=64) AS score,
      bool_or(keyword AND position<=64) AS keyword,min(position) AS position
    FROM ranks GROUP BY oid
  )
  SELECT oid,row_number() OVER (ORDER BY score DESC NULLS LAST,keyword DESC,position,oid) AS rank
  FROM scores ORDER BY rank`

@inject()
export default class SearchService {
  constructor(private embeddings: EmbeddingService) {}

  async search(m: Mission, input: SearchInput) {
    const { q, scope, type, sort, offset = 0 } = input
    const filters = ['c.mission=?', 'c.visible']
    const bindings: (string | number)[] = [m.slug]
    if (scope) {
      filters.push('c.scope=?')
      bindings.push(scope)
    }
    if (type) {
      filters.push('node.types @> ARRAY[?]::text[]')
      bindings.push(type)
    }
    if (input.disputed) filters.push('c.disputed')
    if (input.replicated)
      filters.push(`EXISTS (SELECT 1 FROM research_checks r
        WHERE (r.mission,r.source)=(c.mission,c.oid))`)
    const selected = (Object.keys(gaps) as ResearchGap[]).filter((key) => input[key])
    const conditions = selected.length ? selected.map((key) => gaps[key]) : Object.values(gaps)
    if (input.gaps || selected.length)
      filters.push(
        conditions.map((condition) => '(' + condition + ')').join(input.gaps ? ' OR ' : ' AND ')
      )

    // Filter *both* retrieval paths before their limits. With no keywords
    // there's no embedding request. Only the final page needs summaries.
    const vector = q ? await this.embeddings.query(m, q) : null
    const eligible = `eligible AS NOT MATERIALIZED (
      SELECT c.mission,c.oid,c.created_at,c.search FROM assessed_contributions c
      ${type ? 'JOIN contributions node ON (node.mission,node.oid)=(c.mission,c.oid) AND node.visible' : ''}
      WHERE ${filters.map((filter) => '(' + filter + ')').join(' AND ')}
    )`
    const nearest = vector
      ? `, nearest AS (
      SELECT e.oid,eligible.created_at,e.embedding <=> ?::vector AS distance
      FROM contribution_embeddings e JOIN eligible USING (mission,oid)
      WHERE e.embedding IS NOT NULL ORDER BY distance LIMIT 64
    )`
      : ''
    if (vector) bindings.push(JSON.stringify(vector))

    let page = hybrid + ' LIMIT 9 OFFSET ?'
    if (q && vector && !sort) {
      bindings.push(q, q, Math.max(64, offset + 9))
    } else {
      let candidates = 'SELECT oid,created_at FROM eligible'
      let order = sort === 'oldest' ? 'created_at,oid DESC' : 'created_at DESC,oid'
      if (q) {
        candidates += " WHERE search @@ websearch_to_tsquery('english',?)"
        bindings.push(q)
        if (vector) {
          // Each lexical OID is unique. Later rows already have enough
          // earlier matches to fall outside the page, even after deduplication.
          candidates = `(${candidates} ORDER BY ${order} LIMIT ?)
            UNION SELECT oid,created_at FROM nearest WHERE distance<=0.65`
          bindings.push(offset + 9)
        } else if (!sort) {
          order = "ts_rank_cd(search,websearch_to_tsquery('english',?)) DESC," + order
          bindings.push(q)
        }
      }
      page = `SELECT oid,row_number() OVER () AS rank FROM (
        ${candidates} ORDER BY ${order} LIMIT 9 OFFSET ?
      ) matches`
    }

    const extra = input.gaps || selected.length ? ',' + gapProjection : ''
    const query = `WITH ${eligible}${nearest}, page AS MATERIALIZED (${page})
      SELECT ${researchProjection}${extra} ${sources} AND c.oid IN (SELECT oid FROM page)
      ORDER BY (SELECT rank FROM page WHERE page.oid=c.oid)`
    bindings.push(offset, m.slug)
    const { rows } = vector
      ? await db.transaction(async (trx) => {
          await trx.rawQuery("SET LOCAL hnsw.iterative_scan = 'strict_order'")
          return trx.rawQuery(query, bindings)
        })
      : await db.rawQuery(query, bindings)
    return BoundPage.take<SearchResult>(rows, offset, 12000)
  }
}
