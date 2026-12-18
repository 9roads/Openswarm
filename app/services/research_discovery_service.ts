import { inject } from '@adonisjs/core'
import db from '@adonisjs/lucid/services/db'
import type Mission from '#models/mission'
import type { Board, Details, Summary } from '#types/discovery'
import type { MissionService } from '#types/swarm'
import PeerService from '#services/peer_service'
import { researchProjection, sources } from '../values/discovery_projection.js'
import BoundPage from '#lib/bound_page'
import { digest } from '#lib/protocol'
import Exploration from '#lib/exploration'

@inject()
export default class ResearchDiscoveryService {
  constructor(private peers: PeerService) {}

  async board(m: Mission, service: MissionService, offset: number, reader: string): Promise<Board> {
    const mission = m.slug
    const policy = service.research
    const {
      rows: [stats],
    } = await db.rawQuery(
      `
      WITH groups AS (
        SELECT branch,count(*) AS n FROM active_researchers WHERE mission=? GROUP BY branch
      )
      SELECT coalesce(sum(n),0) AS sample,coalesce(sum(n*(n-1)),0) AS pairs,count(*) AS branches,
        NOT EXISTS (SELECT 1 FROM contributions WHERE mission=? AND visible AND kind<>'seed') AS empty
      FROM groups`,
      [mission, mission]
    )
    const exploration = new Exploration(
      Number(stats.sample),
      Number(stats.pairs),
      Number(stats.branches)
    ).recommendation(stats.empty, policy.adaptive)
    const progress = (await service.progress?.read(mission)) ?? {
      confirmed: null,
      candidates: null,
      objects: [],
    }
    const active = await this.peers.active(m, 0, 4)
    // Rotate a bounded sample of older hypotheses alongside recent evidence.
    // The chronological tail still makes every other visible record reachable.
    const rotation = reader + ':' + m.nextSeq
    const pivot = digest(rotation).slice(0, 40)
    const { rows }: { rows: Summary[] } = await db.rawQuery(
      `
      WITH questions AS MATERIALIZED (
        SELECT oid FROM contributions WHERE mission=? AND visible AND kind='hypothesis' AND oid>=?
        ORDER BY oid LIMIT 64
      ), candidates AS MATERIALIZED (
        (SELECT oid FROM contributions WHERE mission=? AND visible AND kind<>'seed'
          ORDER BY created_at DESC,oid LIMIT 64)
        UNION
        SELECT oid FROM questions
        UNION
        (SELECT oid FROM contributions WHERE mission=? AND visible AND kind='hypothesis' AND oid<?
          ORDER BY oid LIMIT (64 - (SELECT count(*) FROM questions)))
        UNION
        (SELECT oid FROM contributions WHERE mission=? AND visible AND disputed
          ORDER BY created_at DESC,oid LIMIT 16)
        UNION
        (SELECT oid FROM contributions WHERE mission=? AND visible AND kind IN ('result','failure','correction')
          ORDER BY created_at DESC,oid LIMIT 32)
      ), activity AS (
        SELECT branch,count(*) AS n FROM active_researchers WHERE mission=? GROUP BY branch
      ), categorized AS (
        SELECT c.oid,c.created_at,coalesce(a.n,0) AS researchers,
          CASE
            WHEN c.disputed OR c.needs_review OR c.kind='dispute' THEN 'Conflicting evidence'
            WHEN c.kind='hypothesis' AND NOT EXISTS (
              SELECT 1 FROM edges l JOIN contributions t
              ON (t.mission,t.oid)=(l.mission,l.dependent)
              WHERE (l.mission,l.source)=(c.mission,c.oid) AND l.relation='tests'
                AND t.visible AND t.kind IN ('result','failure')
            ) THEN 'Awaiting a first test'
            WHEN c.kind='hypothesis' AND a.n IS NULL THEN 'No active researchers'
            WHEN c.kind IN ('result','failure','correction') AND NOT EXISTS (
              SELECT 1 FROM research_checks r WHERE (r.mission,r.source)=(c.mission,c.oid)
            ) THEN 'Needs an independent check'
            ELSE 'Recent work'
          END AS reason
        FROM assessed_contributions c LEFT JOIN activity a ON a.branch=c.oid
        WHERE c.mission=? AND c.visible AND c.kind<>'seed' AND c.oid IN (SELECT oid FROM candidates)
      ), ordered AS (
        SELECT oid,reason,row_number() OVER (PARTITION BY reason ORDER BY
          researchers,
          CASE WHEN reason IN ('Recent work','Needs an independent check') THEN created_at END DESC,
          md5(oid || ?),oid) AS position
        FROM categorized
      ), picks AS MATERIALIZED (
        SELECT oid,reason,row_number() OVER (ORDER BY position,reason,oid) AS rank
        FROM ordered ORDER BY position,reason,oid LIMIT 32
      ), page AS (
        (SELECT * FROM picks ORDER BY rank LIMIT 9 OFFSET ?)
        UNION ALL
        (SELECT oid,'Earlier work',33 FROM contributions WHERE mission=? AND visible AND kind<>'seed'
          AND oid NOT IN (SELECT oid FROM picks)
          ORDER BY created_at DESC,oid LIMIT 9 OFFSET greatest(0,?-(SELECT count(*) FROM picks)))
      )
      SELECT ${researchProjection},(SELECT reason FROM page WHERE page.oid=c.oid) AS reason
      ${sources} AND c.oid IN (SELECT oid FROM page)
      ORDER BY (SELECT rank FROM page WHERE page.oid=c.oid),c.created_at DESC,c.oid LIMIT 9`,
      [
        mission,
        pivot,
        mission,
        mission,
        pivot,
        mission,
        mission,
        mission,
        mission,
        rotation,
        offset,
        mission,
        offset,
        mission,
      ]
    )
    const meta = {
      policy: 'research' as const,
      research: { ...policy, progress, exploration },
      active: active.items,
      cursor: String(m.nextSeq),
    }
    // Leave room for the first result even when both summaries are long.
    const available = 12100 - (rows.length ? Buffer.byteLength(JSON.stringify(rows[0])) + 1 : 0)
    while (meta.active.length && Buffer.byteLength(JSON.stringify(meta)) > available)
      meta.active.pop()
    return {
      ...meta,
      ...BoundPage.take(rows, offset, 12100 - Buffer.byteLength(JSON.stringify(meta))),
    }
  }

  async inspect(m: Mission, oid: string, checks: number): Promise<Details['research']> {
    // Only physical parent edges count. Do not traverse a hidden subtree or
    // disclose a hidden branch via a visible descendant.
    const {
      rows: [row],
    } = await db.rawQuery(
      `
      WITH RECURSIVE tips AS MATERIALIZED (
        SELECT tip,branch,count(*)::integer AS researchers FROM active_researchers
        WHERE mission=? GROUP BY tip,branch ORDER BY researchers DESC,tip LIMIT 129
      ), ancestry(tip,oid,depth) AS (
        (SELECT tip,tip,0 FROM tips ORDER BY researchers DESC,tip LIMIT 128)
        UNION ALL
        SELECT a.tip,e.source,a.depth+1 FROM ancestry a
        JOIN edges e ON e.dependent=a.oid AND e.mission=? AND e.relation='base'
        JOIN contributions d ON (d.mission,d.oid)=(e.mission,e.source) AND d.visible
        WHERE a.oid<>? AND a.depth<256
      ), live AS (
        SELECT branch,sum(researchers)::integer AS researchers FROM tips
        WHERE tip IN (SELECT tip FROM ancestry WHERE oid=?)
        GROUP BY branch ORDER BY researchers DESC,branch LIMIT 9
      )
      SELECT b.oid AS branch,
        ((SELECT count(*) FROM tips)>128 OR EXISTS (
          SELECT 1 FROM ancestry WHERE depth=256 AND oid<>?
        )) AS truncated,
        (SELECT count(*)::integer FROM edges l JOIN contributions t
          ON (t.mission,t.oid)=(l.mission,l.dependent)
          WHERE (l.mission,l.source)=(c.mission,c.oid) AND l.relation='tests'
            AND t.visible AND t.kind IN ('result','failure')) AS tests,
        (SELECT json_agg(live ORDER BY researchers DESC,branch) FROM live) AS active
      FROM contributions c LEFT JOIN contributions b
        ON (b.mission,b.oid)=(c.mission,c.branch) AND b.visible
      WHERE c.mission=? AND c.oid=? AND c.visible`,
      [m.slug, m.slug, oid, oid, oid, m.slug, oid]
    )
    if (!row) return
    const active = row.active ?? []
    return {
      branch: row.branch,
      tests: row.tests,
      checks,
      active: active.slice(0, 8),
      more: active.length > 8,
      truncated: row.truncated,
    }
  }
}
