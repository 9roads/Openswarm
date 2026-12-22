import { inject } from '@adonisjs/core'
import db from '@adonisjs/lucid/services/db'
import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type {
  DatabaseQueryBuilderContract,
  RawQueryBindings,
} from '@adonisjs/lucid/types/querybuilder'
import { digest, reference } from '#lib/protocol'
import type Mission from '#models/mission'
import EditorialService from '#services/editorial_service'
import type { IndexRecord, MissionService, RestoreRow, Trx } from '#types/swarm'
import { snapshotValidator } from '#validators/publication'
import SnapshotService from '#services/git/snapshot_service'
import ProjectionService from '#services/git/projection_service'
import WalgitService from '#services/git/walgit_service'
import ArtifactVerificationService from '#services/artifact_verification_service'

@inject()
export default class RestoreService {
  constructor(
    private git: WalgitService,
    private snapshots: SnapshotService,
    private projection: ProjectionService,
    private artifacts: ArtifactVerificationService
  ) {}

  // Two ordered passes, with no locks or idle transactions during remote
  // verification. PostgreSQL timestamps must retain microsecond precision.
  async *#pages(mission: string, trx?: Trx) {
    let time = '-infinity'
    let id = '00000000-0000-0000-0000-000000000000'
    while (true) {
      const { rows } = await (trx ?? db).rawQuery(
        `
        WITH page AS (
          SELECT * FROM publications
          WHERE mission=? AND state='published' AND (published_at,id)>(?::timestamptz,?::uuid)
          ORDER BY published_at,id LIMIT 32
        )
        SELECT p.*,p.published_at::text AS receipt_time,to_jsonb(e) AS evaluation,
          to_jsonb(t) AS reservation,
          coalesce((
            SELECT jsonb_agg(to_jsonb(f) || jsonb_build_object('stored',to_jsonb(s),
              'provenance',CASE WHEN f.artifact IS NULL THEN f.source IS NULL
                WHEN f.source IS NULL THEN s.owner=p.owner
                ELSE EXISTS (
                  SELECT 1 FROM publication_files prior JOIN publications origin
                    ON (origin.mission,origin.id)=(prior.mission,prior.push)
                  WHERE (prior.mission,prior.artifact,prior.generation)=(f.mission,f.artifact,f.generation)
                    AND origin.oid=f.source AND origin.state='published'
                ) END) ORDER BY f.path COLLATE "C")
            FROM publication_files f LEFT JOIN artifacts s ON (s.mission,s.id)=(f.mission,f.artifact)
            WHERE (f.mission,f.push)=(p.mission,p.id)
          ),'[]'::jsonb) AS file_rows,
          to_jsonb(a) AS artifact,ca.artifact IS NOT NULL AS retained
        FROM page p
        LEFT JOIN research_transfers t ON (t.mission,t.id,t.owner)=(p.mission,p.transfer,p.owner)
        LEFT JOIN LATERAL (
          SELECT * FROM evaluations v WHERE (v.mission,v.oid)=(p.mission,p.oid)
            AND v.authority='automatic' ORDER BY v.created_at DESC,v.id DESC LIMIT 1
        ) e ON true
        LEFT JOIN contribution_artifacts ca ON (ca.mission,ca.push,ca.owner)=(p.mission,p.id,p.owner)
        LEFT JOIN artifacts a ON (a.mission,a.id,a.owner)=(ca.mission,ca.artifact,ca.owner)
        ORDER BY p.published_at,p.id`,
        [mission, time, id]
      )
      const page: RestoreRow[] = rows
      if (!page.length) return
      yield page
      if (page.length < 32) return
      const last = page.at(-1)!
      time = last.receipt_time
      id = last.id
    }
  }

  async #verify(m: Mission, service: MissionService, p: RestoreRow) {
    if (
      !p.submission ||
      !p.receipt ||
      p.receipt.owner !== p.owner ||
      p.receipt.state !== 'published' ||
      typeof p.receipt.visible !== 'boolean' ||
      p.receipt.oid !== p.oid ||
      p.receipt.id !== p.id ||
      p.receipt.ref !== p.ref ||
      p.ref !== reference(p.oid, m.seed)
    )
      throw new Error('Inconsistent SQL receipt ' + p.id)
    const raw = await this.git.request<unknown>('/_swarm/snapshot', {
      repo: m.repo,
      tip: p.oid,
      base: p.base,
      filePolicy: p.submission.filePolicy,
      files: p.submission.filePolicy ? service.files : undefined,
    })
    const snapshot = await snapshotValidator.validate(raw)
    if (snapshot.tree !== p.tree || snapshot.tip !== p.oid || snapshot.base !== p.base)
      throw new Error('Git snapshot mismatch ' + p.id)
    const parsed = await this.snapshots.parse(m, snapshot, p.submission)
    if (!isDeepStrictEqual(parsed, p.submission)) throw new Error('Admission mismatch ' + p.id)
    const files = parsed.manifest ?? []
    const transfer = p.reservation
    if (
      files.length !== p.file_rows.length ||
      Boolean(transfer) !== Boolean(parsed.filePolicy) ||
      (transfer &&
        (!transfer.completed_at ||
          !isDeepStrictEqual(transfer.policy, parsed.filePolicy) ||
          !isDeepStrictEqual(transfer.manifest, files) ||
          transfer.oid !== p.oid ||
          transfer.base !== p.base ||
          transfer.attempt !== p.attempt ||
          transfer.agent !== p.agent ||
          transfer.generation !== p.generation ||
          transfer.request_key !== p.request_key))
    )
      throw new Error('Transfer mismatch ' + p.id)
    const inputs = new Set([p.base, ...parsed.record.links.map((l) => l.target)])
    const checked = new Set<string>()
    for (const [index, file] of files.entries()) {
      const row = p.file_rows[index]
      if (
        row.path !== file.path ||
        row.blob !== file.blob ||
        row.sha256 !== file.sha256 ||
        row.bytes !== file.bytes ||
        !row.provenance ||
        (row.source && !inputs.has(row.source)) ||
        (file.lfs?.oid ?? null) !== row.lfs_oid ||
        (file.lfs?.size ?? 0) !== Number(row.lfs_size) ||
        Boolean(row.artifact) !== Boolean(file.lfs) ||
        Boolean(row.generation) !== Boolean(file.lfs)
      )
        throw new Error('File retention mismatch ' + p.id)
      if (!file.lfs) continue
      const stored = row.stored
      if (
        !stored ||
        row.generation !== stored.generation ||
        stored.id !== row.artifact ||
        stored.sha256 !== file.lfs.oid ||
        Number(stored.size) !== file.lfs.size
      )
        throw new Error('Missing pinned research object ' + p.id)
      if (!checked.has(stored.id)) await this.artifacts.assertPinned(stored)
      checked.add(stored.id)
    }
    const pointer = parsed.artifact
    if (Boolean(pointer) !== p.retained) throw new Error('Retention mismatch ' + p.id)
    if (pointer) {
      const item = p.artifact
      if (
        !item ||
        item.id !== pointer.artifact ||
        item.sha256 !== pointer.sha256 ||
        Number(item.size) !== pointer.size ||
        item.media_type !== pointer.mediaType
      )
        throw new Error('Missing artifact ' + p.id)
      await this.artifacts.assertPinned(item)
    }
    // Publication checked the JSONB round trip. After the exact comparison
    // above, use that same key order when recomputing the evidence digest.
    const expected = service.verify(p.submission)
    const e = p.evaluation
    if (
      !e ||
      e.owner !== p.owner ||
      e.input_digest !== digest(JSON.stringify(p.submission.digests)) ||
      e.checker !== expected.checker ||
      e.dataset !== expected.dataset ||
      e.outcome !== expected.outcome ||
      e.measured !== expected.measured ||
      !isDeepStrictEqual(e.parameters, expected.parameters) ||
      !isDeepStrictEqual(e.evidence, expected.evidence) ||
      e.evidence_digest !== digest(JSON.stringify(expected.evidence)) ||
      p.receipt.verdict !== expected.outcome ||
      p.receipt.measured !== expected.measured
    )
      throw new Error('Verdict mismatch ' + p.id)
  }

  // This operator command runs on a quiescent restored pilot. Validate the
  // exact receipts twice, so intervening changes cannot reach the replacement.
  async rebuild(m: Mission, apply = false) {
    const mission = m.slug
    const service = await m.service()
    if ((await this.git.ref(m.repo, 'refs/heads/main')) !== m.seed) throw new Error('Seed mismatch')
    const checked = createHash('sha256')
    let verified = 0
    for await (const page of this.#pages(mission)) {
      for (const p of page) await this.#verify(m, service, p)
      checked.update(JSON.stringify(page))
      verified += page.length
    }
    const trx = await db.transaction()
    try {
      const current = await m.lock(trx)
      const indexed = await trx
        .from('contributions')
        .where({ mission })
        .whereNot('oid', m.seed)
        .count('* as n')
        .first()
      const linked = await trx
        .from('publications as p')
        .join('contributions as c', (j) =>
          j
            .on('p.mission', 'c.mission')
            .on('p.id', 'c.push')
            .on('p.oid', 'c.oid')
            .on('p.owner', 'c.owner')
        )
        .where({ 'p.mission': mission, 'p.state': 'published' })
        .count('* as n')
        .first()
      if (
        String(current.next_seq) !== String(m.nextSeq) ||
        Number(indexed?.n) !== verified ||
        Number(linked?.n) !== verified
      )
        throw new Error(
          'Mission changed or missing authenticated records. Restore PostgreSQL first.'
        )
      const before = await this.#fingerprint(trx, mission, service)
      await trx.from('edges').where({ mission }).delete()
      await service.resetProjection?.(mission, trx)
      const replayed = createHash('sha256')
      for await (const page of this.#pages(mission, trx)) {
        replayed.update(JSON.stringify(page))
        const records: IndexRecord[] = page.map((p) => ({
          grant: p,
          visible: p.receipt?.visible === true,
          createdAt: p.receipt_time,
          contribution: {
            ...p.submission!,
            mission: m,
            owner: p.owner,
            oid: p.oid,
            verdict: p.evaluation!,
          },
        }))
        await this.projection.indexBatch(trx, records, true)
        await service.projectBatch?.(
          records.filter((r) => r.visible).map((r) => r.contribution),
          trx
        )
      }
      if (!checked.digest().equals(replayed.digest()))
        throw new Error('Receipts changed during restore')
      await this.#replayPolicy(trx, mission)
      await service.progress?.reconsider?.(mission, null, trx)
      const after = await this.#fingerprint(trx, mission, service)
      const changes = Object.keys(before).filter((key) => before[key] !== after[key])
      if (apply && changes.length) {
        if (service.editorial)
          await EditorialService.withdrawChanged(m, trx, service.editorial, null)
        await m.emit(trx, 'restored', mission)
        await trx.commit()
      } else await trx.rollback()
      return { mission, verified, applied: apply && changes.length > 0, changes, before, after }
    } catch (error) {
      await trx.rollback()
      throw error
    }
  }

  async #replayPolicy(trx: Trx, mission: string) {
    await trx.from('mission_suspensions').where({ mission }).delete()
    await trx.rawQuery(
      `
      INSERT INTO mission_suspensions(mission,owner)
      SELECT mission,owner FROM (
        SELECT DISTINCT ON (owner) mission,owner,action FROM moderation_events
        WHERE mission=? AND action IN ('suspend','reinstate') ORDER BY owner,id DESC
      ) current_policy WHERE action='suspend'`,
      [mission]
    )
    await trx.rawQuery(
      `
      UPDATE contributions c SET
        visible=CASE WHEN flags.hide IS NULL AND flags.show IS NULL THEN c.visible
          ELSE coalesce(flags.show,0)>coalesce(flags.hide,0) END,
        disputed=coalesce(flags.dispute,0)>coalesce(flags.resolved,0)
      FROM (
        SELECT mission,oid,max(id) FILTER(WHERE action='restrict') AS hide,
          max(id) FILTER(WHERE action='restore') AS show,
          max(id) FILTER(WHERE action='disputed') AS dispute,
          max(id) FILTER(WHERE action='resolve') AS resolved
        FROM moderation_events WHERE mission=? AND oid IS NOT NULL GROUP BY mission,oid
      ) flags WHERE (c.mission,c.oid)=(flags.mission,flags.oid)`,
      [mission]
    )
  }

  async #hashRows(trx: Trx, query: DatabaseQueryBuilderContract) {
    const hash = createHash('sha256')
    const { sql, bindings } = query.toSQL()
    await trx.rawQuery('DECLARE records NO SCROLL CURSOR FOR ' + sql, bindings as RawQueryBindings)
    while (true) {
      const { rows } = await trx.rawQuery('FETCH FORWARD 128 FROM records')
      for (const row of rows) hash.update(JSON.stringify(row) + '\n')
      if (rows.length < 128) break
    }
    await trx.rawQuery('CLOSE records')
    return hash.digest('hex')
  }

  async #fingerprint(
    trx: Trx,
    mission: string,
    service: MissionService
  ): Promise<Record<string, string>> {
    const rows = (table: string, keys: string[]) =>
      this.#hashRows(trx, trx.from(table).where({ mission }).orderBy(keys))
    // Reuse the transaction cursor sequentially, including for empty tables.
    const projections = service.projections?.(mission, trx) ?? []
    let ranking = ''
    for (const query of projections) ranking += await this.#hashRows(trx, query)
    return {
      contributions: await rows('contributions', ['oid']),
      edges: await rows('edges', ['source', 'dependent', 'relation']),
      suspensions: await rows('mission_suspensions', ['owner']),
      ranking: digest(ranking + (await rows('research_checks', ['source', 'owner', 'report']))),
    }
  }
}
