import { inject } from '@adonisjs/core'
import db from '@adonisjs/lucid/services/db'
import logger from '@adonisjs/core/services/logger'
import type Mission from '#models/mission'
import SwarmException from '#exceptions/swarm_exception'
import type { Screening } from '#types/screening'
import type { Publication } from '#types/swarm'
import { reference, digest, sourceIds } from '#lib/protocol'
import ScreenedCommit from '../../git/screened_commit.js'
import ScreeningService from '#services/screening_service'
import AdmissionService from '#services/git/admission_service'
import WalgitService from '#services/git/walgit_service'
import PublicationService from '#services/git/publication_service'

@inject()
export default class PromotionService {
  constructor(
    private screening: ScreeningService,
    private admission: AdmissionService,
    private git: WalgitService,
    private publication: PublicationService
  ) {}

  async drain(m: Mission) {
    const mission = m.slug
    await db.transaction(async (trx) => {
      await m.lock(trx)
      const expired = await trx
        .from('screenings')
        .where({ mission, state: 'pending' })
        .whereRaw('expires_at<=now()')
        .orderBy('expires_at')
        .select('id')
        .limit(32)
      for (const row of expired)
        await this.screening.reject(
          trx,
          mission,
          row.id,
          'expired',
          'Screening expired after seven days.'
        )
    })
    const due = await db
      .from('screenings')
      .where({ mission, state: 'approved' })
      .whereRaw('retry_at<=now()')
      .orderBy('retry_at')
      .select('id')
      .limit(4)
    for (const row of due) await this.promote(m, row.id)
  }

  async promote(m: Mission, id: string) {
    const mission = m.slug
    let retryAt: Date | undefined
    try {
      // Only one sender at a time. A dead sender leaves a recoverable lease.
      // Use JS Date precision so we can match the exact lease after I/O.
      const [s]: Screening[] = await db
        .from('screenings')
        .where({ mission, id, state: 'approved' })
        .whereRaw('retry_at<=clock_timestamp()')
        .update({
          retry_at: db.raw("date_trunc('milliseconds',clock_timestamp())+interval '1 minute'"),
        })
        .returning('*')
      if (!s) return
      retryAt = s.retry_at
      const service = await m.service()
      const commit = new ScreenedCommit(s.snapshot, s.base, service.files)
      if (commit.oid !== s.oid) throw new SwarmException('snapshot_changed')
      const pack = commit.pack()
      const record = JSON.parse(commit.controls['swarm.json']) as { links: { target: string }[] }
      const p = await this.#grant(m, s, commit.tree, sourceIds(s.base, record.links))
      if (!p) return
      // Check the server-built snapshot before sending. WalGit independently
      // reads the pack and repeats admission via its signed callback.
      if (p.state === 'admitted') {
        const result = await this.publication.finalize(m, id)
        if (result.retry !== 'push_same_tip') return
        if (s.expires_at <= new Date()) throw new SwarmException('promotion_expired')
      }
      if (p.state === 'requested' && s.expires_at <= new Date())
        throw new SwarmException('promotion_expired')
      await this.admission.admit({
        repo: m.repo,
        push: id,
        base: p.base,
        tip: p.oid,
        bytes: pack.length,
        tree: commit.tree,
        files: commit.controls,
        commit: s.snapshot.commit,
        manifest: commit.manifest.entries,
        filePolicy: service.filePolicy,
      })
      const ticket = this.git.ticket(m, p, service.files, service.filePolicy)
      await this.git.promote(m.repo, p, pack, ticket)
      await this.publication.finalize(m, id)
    } catch (error) {
      // Never discard an admitted snapshot on an uncertain write. Exact-ref
      // reconciliation and a create-only retry are safe even after a timeout.
      if (
        retryAt &&
        error instanceof SwarmException &&
        [403, 409, 422].includes(error.status) &&
        !['lfs_writes_paused', 'mission_changed'].includes(error.code!)
      ) {
        const refused = ['git_pack_rejected', 'promotion_expired'].includes(error.code!)
        if (refused) {
          const result = await this.publication.finalize(m, id)
          if (result.retry !== 'push_same_tip') return
        }
        await db.transaction(async (trx) => {
          await m.lock(trx)
          // A newer sender may already have returned this snapshot to an
          // editor. A late failure must not discard it or its descendants.
          const current = await trx
            .from('screenings')
            .where({ mission, id, state: 'approved', retry_at: retryAt })
            .select(trx.raw("snapshot->>'screeningGrant' as exemption"))
            .forUpdate()
            .first()
          if (!current) return
          const p = await trx.from('publications').where({ mission, id }).first()
          if (p?.state === 'admitted' && refused) {
            // Preserve admitted ownership and evidence for the operator.
            await trx
              .from('publications')
              .where({ mission, id })
              .update({ state: 'held', error: error.code })
            await this.screening.reject(trx, mission, id, 'held', error.code!)
            return
          }
          if (p && p.state !== 'requested') return
          if (error.code === 'inactive_screening_grant' && current.exemption && p) {
            // No admission or ticket exists yet. Keep the original private
            // snapshot and receipt ID for ordinary editor screening.
            await trx
              .from('screenings')
              .where({ mission, id })
              .update({
                state: 'pending',
                snapshot: trx.raw("snapshot - 'screeningGrant'"),
                decided_at: null,
                retry_at: trx.raw('clock_timestamp()'),
              })
            await trx.from('publications').where({ mission, id, state: 'requested' }).delete()
            return
          }
          if (p)
            await trx
              .from('publications')
              .where({ mission, id })
              .update({ state: 'rejected', error: error.code })
          await this.screening.reject(trx, mission, id, 'rejected', error.code!)
        })
        return
      }
      logger.warn({ mission, id }, 'Screened publication needs retry')
    }
  }

  async #grant(m: Mission, s: Screening, tree: string, targets: string[]) {
    const {
      mission,
      id,
      owner,
      agent,
      base,
      oid,
      attempt,
      generation,
      action,
      request_key: requestKey,
    } = s
    return db.transaction(async (trx) => {
      await m.lock(trx)
      if (
        !(await trx
          .from('screenings')
          .where({ mission, id, state: 'approved', retry_at: s.retry_at })
          .select('id')
          .forUpdate()
          .first())
      )
        return
      const old: Publication = await trx.from('publications').where({ mission, id }).first()
      const expiresAt = trx.raw("clock_timestamp()+interval '3 minutes'")
      await trx
        .from('research_transfers')
        .where({ mission, id })
        .update({ expires_at: trx.raw("clock_timestamp()+interval '7 days'") })
      if (old) {
        if (!['requested', 'admitted'].includes(old.state)) return
        const [p]: Publication[] = await trx
          .from('publications')
          .where({ mission, id })
          .update({ expires_at: expiresAt })
          .returning('*')
        return p
      }
      if (
        base !== null &&
        !(await trx.from('contributions').where({ mission, oid: base, visible: true }).first())
      )
        throw new SwarmException('unknown_source', 422)
      const [t] = await trx
        .from('research_transfers')
        .where({ mission, id })
        .update({ base, pending_base: null })
        .returning('id')
      if (!t) throw new SwarmException('transfer_required', 422)
      // Resolve inherited pointers against the now-published parent or
      // an explicitly cited ancestor. Admission checks eligibility again.
      if (targets.length)
        await trx.rawQuery(
          `
        WITH sources AS (
          SELECT DISTINCT ON (f.artifact) f.artifact,p.oid
          FROM publication_files f JOIN publications p ON (p.mission,p.id)=(f.mission,f.push)
          WHERE p.mission=? AND p.state='published' AND p.oid=ANY(?::text[]) AND f.artifact IS NOT NULL
          ORDER BY f.artifact,(p.oid=?) DESC,p.oid
        )
        UPDATE transfer_objects o SET source=s.oid FROM sources s
        WHERE o.mission=? AND o.transfer=? AND o.artifact=s.artifact
          AND (o.source IS NULL OR NOT o.source=ANY(?::text[]))`,
          [mission, targets, base ?? '', mission, id, targets]
        )
      const [p]: Publication[] = await trx
        .table('publications')
        .insert({
          mission,
          id,
          owner,
          agent,
          request_key: requestKey,
          attempt,
          generation,
          action,
          base,
          oid,
          tree,
          transfer: id,
          fingerprint: digest(JSON.stringify([agent, attempt, generation, base, oid, action])),
          ref: reference(oid),
          expires_at: expiresAt,
        })
        .returning('*')
      return p
    })
  }
}
