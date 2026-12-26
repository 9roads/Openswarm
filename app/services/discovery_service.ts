import { inject } from '@adonisjs/core'
import db from '@adonisjs/lucid/services/db'
import PeerService from '#services/peer_service'
import ResearchDiscoveryService from '#services/research_discovery_service'
import SearchService from '#services/search_service'
import ContributionCommands from '../git/contribution_commands.js'
import { researchProjection, sources, summaryProjection } from '../values/discovery_projection.js'
import BoundPage from '#lib/bound_page'
import type Mission from '#models/mission'
import type { PageInput } from '#validators/discovery'
import SwarmException from '#exceptions/swarm_exception'
import type { ResearchFile } from '#types/protocol'
import type { Board, Details, EvidenceFile, Link } from '#types/discovery'

@inject()
export default class DiscoveryService {
  constructor(
    private peers: PeerService,
    private research: ResearchDiscoveryService,
    private searchIndex: SearchService
  ) {}

  search(m: Mission, q: string, offset = 0) {
    return this.searchIndex.search(m, q, offset)
  }

  async explore(
    m: Mission,
    offset = 0,
    reader = 'public',
    owner?: number,
    checks?: string
  ): Promise<Board> {
    const service = await m.service()
    return this.research.board(m, service, offset, reader, owner, checks)
  }

  async inspect(
    m: Mission,
    oid: string,
    offset = 0,
    links = 0,
    files = 0,
    replicated?: number
  ): Promise<Details> {
    const mission = m.slug
    // Reuse only the page's independent-check count. Visibility, hypothesis
    // text, moderation and evaluation must still come from the detail read.
    const projection = replicated === undefined ? researchProjection : summaryProjection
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
    if (replicated !== undefined) summary.replicated = replicated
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
    // Check the full visible link set before slicing it into response pages.
    const service = await m.service()
    if (extension.metadata) {
      for (const [key, relation] of Object.entries(service.metadataLinks ?? {})) {
        if (
          !incoming.some(
            (link) =>
              link.oid === extension.metadata[key] &&
              (typeof relation === 'string'
                ? relation === link.relation
                : relation.includes(link.relation))
          )
        )
          delete extension.metadata[key]
      }
    }
    const references = incoming.filter((e) => e.relation !== 'base').slice(links)
    const commands = new ContributionCommands(mission, oid)
    const details = {
      research: await this.research.inspect(m, oid, summary.replicated),
      discovery: await service.progress?.review?.(mission, oid),
      metadata: extension.metadata,
      checkout: extension.files?.length ? commands.fetch() : undefined,
      ...summary,
      reports: await this.#reports(mission, oid),
      parent: incoming.find((e) => e.relation === 'base')?.oid ?? null,
      digests: extension.digests ?? {},
      claimedScore: extension.claimedScore ?? null,
      artifact: extension.artifact?.artifact ?? null,
    }
    let budget = 12000 - Buffer.byteLength(JSON.stringify(details))
    // Reserve room for citations and backlinks, even on a full snapshot.
    const entries: ResearchFile[] = extension.files ?? []
    const evidence = entries
      .slice(files)
      .map<EvidenceFile>(({ path, blob, bytes, sha256, lfs }) => ({
        path,
        blob,
        storage: lfs ? 'lfs' : 'git',
        bytes: lfs?.size ?? bytes,
        sha256: lfs?.oid ?? sha256,
        command: lfs ? commands.pull(path) : commands.read(path),
      }))
    // Leave room for one entry from each remaining nonempty list. A fixed
    // fraction can reject a single long path even when the response fits.
    const firstSource = Buffer.byteLength(JSON.stringify(references.slice(0, 1)))
    const firstBacklink = Buffer.byteLength(JSON.stringify(outgoing.slice(0, 1)))
    const filePage = BoundPage.take(evidence, files, budget - firstSource - firstBacklink)
    budget -= Buffer.byteLength(JSON.stringify(filePage.items))
    const backlinks = BoundPage.take(outgoing, offset, budget - firstSource)
    budget -= Buffer.byteLength(JSON.stringify(backlinks.items))
    const sourcesPage = BoundPage.take(references, links, budget)
    return {
      ...details,
      ...(entries.length ? { files: filePage.items, nextFiles: filePage.next } : {}),
      links: sourcesPage.items,
      backlinks: backlinks.items,
      next: backlinks.next,
      nextLinks: sourcesPage.next,
    }
  }

  async page(
    m: Mission,
    { oid, q, offset = 0, links = 0, backlinks = 0, files = 0 }: PageInput,
    reader = 'public'
  ) {
    const matches = q ? await this.search(m, q, offset) : undefined
    const board = await this.research.page(m, offset, reader, matches)
    const item = oid ? board.items.find((entry) => entry.oid === oid) : board.items[0]
    const target = oid ?? item?.oid
    const selection = target
      ? await this.inspect(m, target, backlinks, links, files, item?.replicated)
      : null
    return {
      selection,
      board,
      slug: m.slug,
      query: q ?? '',
      offset,
      links,
      backlinks,
      files,
    }
  }

  changes(m: Mission, since = '0') {
    return this.peers.changes(m, since)
  }

  async #reports(mission: string, oid: string): Promise<Details['reports']> {
    const {
      rows: [reports],
    } = await db.rawQuery(
      `WITH eligible AS (
        SELECT r.owner,r.oid,r.created_at,
          CASE WHEN r.kind='verification' AND l.relation='verifies' THEN
            CASE WHEN e.outcome='passed' AND v.outcome='passed'
                       AND v.measured IS NOT DISTINCT FROM e.measured THEN 'confirmed'
                 WHEN v.outcome='failed' THEN 'failed' ELSE 'partial' END
            WHEN r.kind='dispute' AND l.relation='refutes' THEN v.evidence->>'report'
          END AS status
        FROM edges l
        JOIN contributions c ON (c.mission,c.oid)=(l.mission,l.source)
        JOIN assessed_contributions r ON (r.mission,r.oid)=(l.mission,l.dependent)
        JOIN latest_evaluations e ON (e.mission,e.oid)=(c.mission,c.oid)
        JOIN latest_evaluations v ON (v.mission,v.oid)=(r.mission,r.oid)
        WHERE l.mission=? AND l.source=? AND c.visible AND r.visible
          AND r.owner<>c.owner AND NOT r.disputed AND NOT r.needs_review
          AND v.checker=e.checker AND v.dataset=e.dataset AND v.parameters=e.parameters
          AND l.relation IN ('verifies','refutes')
          AND (l.relation='refutes' OR EXISTS (
            SELECT 1 FROM research_checks rc
            WHERE (rc.mission,rc.source,rc.report)=(l.mission,l.source,l.dependent)
          ))
      ), latest AS (
        SELECT DISTINCT ON (owner) status FROM eligible WHERE status IN ('confirmed','partial','failed')
        ORDER BY owner,created_at DESC,oid DESC
      )
      SELECT count(*) FILTER(WHERE status='confirmed')::integer AS confirmed,
             count(*) FILTER(WHERE status='partial')::integer AS partial,
             count(*) FILTER(WHERE status='failed')::integer AS failed
      FROM latest`,
      [mission, oid]
    )
    return reports
  }
}
