import { inject } from '@adonisjs/core'
import db from '@adonisjs/lucid/services/db'
import BoundPage from '#lib/bound_page'
import { researchProjection, sources } from '../values/discovery_projection.js'
import EmbeddingService from '#services/embedding_service'
import type Mission from '#models/mission'
import type { Summary } from '#types/discovery'

const lexical = `
  SELECT oid,ts_rank_cd(search,websearch_to_tsquery('english',?)) AS relevance,created_at
  FROM contributions WHERE mission=? AND visible AND search @@ websearch_to_tsquery('english',?)
  ORDER BY relevance DESC,created_at DESC,oid LIMIT ?`

// Reciprocal rank fusion, followed by any remaining full-text results.
const hybrid = `
  WITH lexical AS (${lexical}), nearest AS (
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
  )
  SELECT oid,coalesce(score,0)::double precision AS relevance,
    row_number() OVER (ORDER BY score DESC NULLS LAST,keyword DESC,position,oid) AS rank
  FROM scores ORDER BY rank`

@inject()
export default class SearchService {
  constructor(private embeddings: EmbeddingService) {}

  async search(m: Mission, q: string, offset = 0) {
    const mission = m.slug
    const vector = await this.embeddings.query(m, q)
    if (!vector) {
      const { rows } = await db.rawQuery(
        `SELECT ${researchProjection} ${sources}
        AND c.search @@ websearch_to_tsquery('english',?)
        ORDER BY ts_rank_cd(c.search,websearch_to_tsquery('english',?)) DESC,c.created_at DESC,c.oid
        LIMIT 9 OFFSET ?`,
        [mission, q, q, offset]
      )
      return BoundPage.take<Summary>(rows, offset, 12000)
    }

    const { rows } = await db.transaction(async (trx) => {
      await trx.rawQuery("SET LOCAL hnsw.iterative_scan = 'strict_order'")
      return trx.rawQuery(
        `WITH page AS (${hybrid} LIMIT 9 OFFSET ?)
           SELECT ${researchProjection} ${sources} AND c.oid IN (SELECT oid FROM page)
           ORDER BY (SELECT rank FROM page WHERE page.oid=c.oid)`,
        [q, mission, q, Math.max(64, offset + 9), JSON.stringify(vector), mission, offset, mission]
      )
    })
    return BoundPage.take<Summary>(rows, offset, 12000)
  }
}
