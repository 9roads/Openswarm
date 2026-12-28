import { inject } from '@adonisjs/core'
import db from '@adonisjs/lucid/services/db'
import type Mission from '#models/mission'
import type { Board, Details, MissionPage, Summary } from '#types/discovery'
import type { MissionService } from '#types/swarm'
import PeerService from '#services/peer_service'
import { gaps, researchProjection, sources } from '../values/discovery_projection.js'
import BoundPage from '#lib/bound_page'
import { digest } from '#lib/protocol'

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
    const { exploration, active, cursor } = await this.#overview(m, service.skySearchPercent)
    const progress = (await service.progress?.read(mission)) ?? {}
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
    const overview = await this.#overview(m)
    if (matches) return { ...overview, ...matches }

    const { rows } = await this.#ranked(m, offset, reader)
    return { ...overview, ...BoundPage.take(rows, offset, 12000) }
  }

  async #overview(m: Mission, skySearchPercent?: number) {
    const visible = await db
      .from('contributions')
      .where({ mission: m.slug, visible: true })
      .select('oid')
      .first()
    const explore = visible ? m.explorationPercent : 100
    const exploration: MissionPage['board']['exploration'] = { probability: explore / 100 }
    // Explore takes priority, including on an empty board.
    if (skySearchPercent !== undefined)
      exploration.skySearchProbability = Math.min(skySearchPercent, 100 - explore) / 100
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
        (SELECT oid FROM contributions WHERE mission=? AND visible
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
            WHEN ${gaps.conflicting} THEN 'Conflicting evidence'
            WHEN ${gaps.untested} THEN 'Awaiting a first test'
            WHEN ${gaps.inactive} THEN 'No active researchers'
            WHEN ${gaps.unverified} THEN 'Needs an independent check'
            ELSE 'Recent work'
          END AS reason
        FROM assessed_contributions c LEFT JOIN activity a ON a.branch=c.oid
        WHERE c.mission=? AND c.visible AND c.oid IN (SELECT oid FROM candidates)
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
        (SELECT oid,'Earlier work',33 FROM contributions WHERE mission=? AND visible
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
