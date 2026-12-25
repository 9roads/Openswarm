import { inject } from '@adonisjs/core'
import db from '@adonisjs/lucid/services/db'
import type Mission from '#models/mission'
import type { Board, Details, ExplorationHistory, Summary } from '#types/discovery'
import type { MissionService } from '#types/swarm'
import PeerService from '#services/peer_service'
import { researchProjection, sources } from '../values/discovery_projection.js'
import BoundPage from '#lib/bound_page'
import { digest } from '#lib/protocol'
import Exploration from '#lib/exploration'

@inject()
export default class ResearchDiscoveryService {
  constructor(private peers: PeerService) {}

  async board(
    m: Mission,
    service: MissionService,
    offset: number,
    reader: string,
    owner?: number,
    checks?: string
  ): Promise<Board> {
    const mission = m.slug
    const policy = service.research
    const { exploration, active, cursor } = await this.#overview(m, service)
    const progress = (await service.progress?.read(mission)) ?? {
      confirmed: null,
      candidates: null,
      objects: [],
    }
    const { rows, pivot } = await this.#ranked(m, offset, reader)
    const checklist = await service.checklist?.(mission, pivot, offset, owner, checks)
    const meta = {
      policy: 'research' as const,
      // Keep the mission's cursor getter live while reducing the response to fit.
      research: Object.assign(checklist ?? {}, policy, { progress, exploration }),
      active,
      cursor,
    }
    // Leave room for the first result even when both summaries are long.
    const available = 12100 - (rows.length ? Buffer.byteLength(JSON.stringify(rows[0])) + 1 : 0)
    // Optional rechecks yield space to outstanding questions and active work.
    if (checklist && Buffer.byteLength(JSON.stringify(meta)) > available) checklist.rechecks.pop()
    const openChecks = checklist?.openChecks
    while (
      openChecks &&
      openChecks.length > 1 &&
      Buffer.byteLength(JSON.stringify(meta)) > available
    )
      openChecks.pop()
    while (meta.active.length && Buffer.byteLength(JSON.stringify(meta)) > available)
      meta.active.pop()
    return {
      ...meta,
      ...BoundPage.take(rows, offset, 12100 - Buffer.byteLength(JSON.stringify(meta))),
    }
  }

  async page(m: Mission, offset: number, reader: string, matches?: Pick<Board, 'items' | 'next'>) {
    const overview = await this.#overview(m, await m.service())
    if (matches) return { ...overview, ...matches }

    const { rows } = await this.#ranked(m, offset, reader)
    return { ...overview, ...BoundPage.take(rows, offset, 12000) }
  }

  async #overview(m: Mission, service: MissionService) {
    const exploration = await this.#exploration(m.slug, service.research.adaptive)
    const active = await this.peers.active(m, 0, 4)
    return { exploration, active: active.items, cursor: String(m.nextSeq) }
  }

  async #ranked(m: Mission, offset: number, reader: string) {
    const mission = m.slug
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
              SELECT 1 FROM edges l
              WHERE (l.mission,l.source)=(c.mission,c.oid) AND l.relation='tests'
                AND l.tested_at IS NOT NULL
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
    return { rows, pivot }
  }

  async #exploration(mission: string, adaptive: boolean) {
    // One row per Develop start, independent of publications and lease expiry.
    // After 256 starts the remaining weight is below 0.000003% of the total.
    // Walk each distinct starting base once, including links on results.
    const {
      rows: [history],
    }: { rows: ExplorationHistory[] } = await db.rawQuery(
      `
      WITH recent AS MATERIALIZED (
        -- A session can end and the tip can move. Only the starting branch
        -- describes the decision made when this investigation began.
        SELECT a.id,a.created_at,a.base,h.oid AS branch FROM attempts a
        JOIN owners o ON o.id=a.owner AND NOT o.suspended
        JOIN contributions b ON (b.mission,b.oid)=(a.mission,a.base) AND b.visible
        JOIN contributions h ON (h.mission,h.oid)=(a.mission,b.branch) AND h.visible
        JOIN contributions t ON (t.mission,t.oid)=(a.mission,a.tip) AND t.visible
        WHERE a.mission=:mission AND a.activity='develop' AND a.task IS NULL
          AND NOT EXISTS (SELECT 1 FROM mission_suspensions s
            WHERE (s.mission,s.owner)=(a.mission,a.owner))
        ORDER BY a.created_at DESC,a.id LIMIT 256
      ), dependencies AS NOT MATERIALIZED (
        SELECT source,dependent FROM edges
        WHERE mission=:mission AND relation IN ('base','builds_on')
      ), bases AS MATERIALIZED (
        SELECT ARRAY(SELECT DISTINCT base FROM recent) AS ids
        WHERE (SELECT count(*) FROM recent)>=2
      ), nodes AS (
        -- Walk up to 256 distinct dependencies per base. A second starting
        -- point already has its own walk. Reuse it for the rest of the path.
        SELECT node.oid,node.hypothesis,bool_or(node.oid<>start.oid) AS has_child
        FROM bases CROSS JOIN unnest(bases.ids) start(oid)
        CROSS JOIN LATERAL (
          WITH RECURSIVE walk(oid,hypothesis) AS (
            SELECT oid,kind='hypothesis' FROM contributions
            WHERE mission=:mission AND oid=start.oid AND visible
            UNION
            (SELECT p.oid,p.kind='hypothesis' FROM walk w
             CROSS JOIN LATERAL (
               SELECT DISTINCT source FROM dependencies WHERE dependent=w.oid
             ) e
             JOIN contributions p ON p.mission=:mission AND p.oid=e.source
               AND p.visible AND p.kind<>'seed'
             WHERE w.oid=start.oid OR w.oid<>ALL(bases.ids)
             ORDER BY p.oid)
          )
          SELECT * FROM walk LIMIT :records
        ) node GROUP BY node.oid,node.hypothesis
      ), graph AS (
        SELECT n.oid,n.hypothesis,ARRAY(
          SELECT DISTINCT source FROM dependencies WHERE dependent=n.oid
        ) AS parents FROM nodes n
      ), siblings AS (
        -- An alternative counts even if nobody visited it. Stop at the next
        -- hypothesis on each route, including routes through ordinary results.
        SELECT n.oid,ARRAY(
          WITH RECURSIVE children(oid,hypothesis) AS (
            SELECT n.oid,false
            UNION
            (SELECT c.oid,c.kind='hypothesis' FROM children d
             CROSS JOIN unnest(ARRAY(
               SELECT DISTINCT dependent FROM dependencies WHERE source=d.oid
               ORDER BY dependent LIMIT :fanout
             )) e(dependent)
             JOIN contributions c ON c.mission=:mission AND c.oid=e.dependent AND c.visible
             WHERE NOT d.hypothesis ORDER BY c.oid)
          )
          SELECT oid FROM (SELECT * FROM children LIMIT :records) child WHERE hypothesis LIMIT 2
        ) AS alternatives FROM nodes n WHERE n.hypothesis AND n.has_child
      ), horizon AS (
        SELECT CASE WHEN count(*)=256 THEN min(created_at) ELSE '-infinity'::timestamptz END AS since
        FROM recent
      ), reports AS MATERIALIZED (
        SELECT mission,oid FROM contributions
        WHERE mission=:mission AND visible AND kind IN ('result','failure')
          AND created_at >= (SELECT since FROM horizon)
        ORDER BY created_at DESC,oid LIMIT 1024
      ), candidates AS (
        -- A new test can target a hypothesis older than the history window.
        (SELECT mission,oid FROM contributions
          WHERE mission=:mission AND visible AND kind='hypothesis'
            AND created_at >= (SELECT since FROM horizon)
          ORDER BY created_at DESC,oid LIMIT 1024)
        UNION
        SELECT r.mission,unnest(ARRAY(
          SELECT e.source FROM edges e
          WHERE (e.mission,e.dependent)=(r.mission,r.oid) AND e.relation='tests'
        )) FROM reports r
      ), events AS (
        -- Use the earliest visible test even if it predates the window.
        -- Repeated tests must not refresh that date.
        SELECT coalesce(t.first_test,h.created_at) AS occurred,t.first_test IS NULL AS waiting
        FROM candidates q JOIN contributions h USING(mission,oid)
        LEFT JOIN LATERAL (
          SELECT e.tested_at AS first_test FROM edges e
          WHERE (e.mission,e.source)=(h.mission,h.oid) AND e.relation='tests'
            AND e.tested_at IS NOT NULL
          ORDER BY e.tested_at LIMIT 1
        ) t ON true
        WHERE h.visible AND h.kind='hypothesis'
      ), backlog AS (
        SELECT (SELECT count(*) FROM recent WHERE created_at > occurred) AS age,
          count(*) FILTER (WHERE waiting) AS untested,
          count(*) FILTER (WHERE NOT waiting) AS "firstTests"
        FROM events WHERE occurred >= (SELECT since FROM horizon)
        GROUP BY age
      )
      SELECT NOT EXISTS (
        SELECT 1 FROM contributions WHERE mission=:mission AND visible AND kind<>'seed'
      ) AS empty,coalesce(json_agg(base ORDER BY created_at DESC,id),'[]') AS starts,
        count(DISTINCT branch)::integer AS branches,
        coalesce((SELECT json_object_agg(oid,
          json_build_object('hypothesis',hypothesis,'parents',parents)) FROM graph),'{}') AS graph,
        coalesce((SELECT json_object_agg(oid,alternatives) FROM siblings),'{}') AS alternatives,
        coalesce((SELECT json_agg(backlog ORDER BY age) FROM backlog),'[]') AS backlog
      FROM recent`,
      { mission, records: Exploration.maxAncestors + 1, fanout: Exploration.maxAncestors }
    )
    return new Exploration(history).recommendation(adaptive)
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
        (SELECT count(*)::integer FROM edges l
          WHERE (l.mission,l.source)=(c.mission,c.oid) AND l.relation='tests'
            AND l.tested_at IS NOT NULL) AS tests,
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
