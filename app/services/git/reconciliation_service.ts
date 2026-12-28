import ArtifactVerificationService from '#services/artifact_verification_service'
import { inject } from '@adonisjs/core'
import CoordinationService from '#services/coordination_service'
import EmbeddingService from '#services/embedding_service'
import db from '@adonisjs/lucid/services/db'
import logger from '@adonisjs/core/services/logger'
import Mission from '#models/mission'
import swarm from '#config/swarm'
import WalgitService from '#services/git/walgit_service'
import ConflictService from '#services/git/conflict_service'
import PromotionService from '#services/git/promotion_service'
import PublicationService from '#services/git/publication_service'
import { auditValidator, bridgeValidator } from '#validators/reconciliation'
import { eventsValidator, type GitEvent } from '#validators/git_event'

@inject()
export default class ReconciliationService {
  constructor(
    private git: WalgitService,
    private promotions: PromotionService,
    private publications: PublicationService,
    private conflicts: ConflictService,
    private coordination: CoordinationService,
    private artifacts: ArtifactVerificationService,
    private embeddings: EmbeddingService
  ) {}

  async expireDevices() {
    // Device challenges have global scope and expire independently of missions.
    await db.rawQuery(
      'DELETE FROM device_logins WHERE challenge IN (SELECT challenge FROM device_logins WHERE expires_at<=now() ORDER BY expires_at LIMIT 4096 FOR UPDATE SKIP LOCKED)'
    )
  }

  async ingest(events: GitEvent[]) {
    if (!events.length) return
    const missions = await Mission.registered([...new Set(events.map((e) => e.repo))])
    const slugs = new Map(missions.map((m) => [m.repo, m.slug]))
    const rows = events.map((event) => ({
      mission: slugs.get(event.repo)!,
      repo: event.repo,
      seq: event._walgit.seq,
      ref_name: event.ref_name,
      old_oid: event.old,
      new_oid: event.new,
      correlation_id: event.correlation_id,
    }))
    await db.table('git_events').multiInsert(rows).onConflict(['repo', 'seq', 'ref_name']).ignore()
  }

  async #drain(m: Mission) {
    const mission = m.slug
    const batch = await db.transaction(async (trx) => {
      const retry = trx.raw("clock_timestamp()+interval '1 minute'")
      const events = await trx
        .from('git_events')
        .where({ mission, state: 'pending' })
        .whereRaw('retry_at<=now()')
        .orderBy('retry_at')
        .limit(32)
        .forUpdate()
        .skipLocked()
      const pending = await trx
        .from('publications')
        .where({ mission, state: 'admitted' })
        .whereRaw('retry_at<=now()')
        .orderBy('retry_at')
        .limit(16)
        .forUpdate()
        .skipLocked()
        .select('id', 'ref')
      if (events.length)
        await trx
          .from('git_events')
          .where({ mission, repo: m.repo, state: 'pending' })
          .whereIn(
            ['seq', 'ref_name'],
            events.map((e) => [e.seq, e.ref_name])
          )
          .update({ retry_at: retry })
      if (pending.length)
        await trx
          .from('publications')
          .where({ mission })
          .whereIn(
            'id',
            pending.map((p) => p.id)
          )
          .update({ retry_at: retry })
      return { events, pending }
    })
    const { events, pending } = batch
    const refs = [...new Set(events.map((e) => e.ref_name))]
    const receipts = await db
      .from('publications')
      .where({ mission })
      .whereIn('ref', refs)
      .whereIn('state', ['published', 'admitted', 'held'])
      .select('ref', 'id', 'state', 'oid')
    const work = new Set<string>(pending.map((p) => p.id))
    const done: string[][] = []
    const held: string[][] = []
    const conflicts = []
    for (const event of events) {
      const key = [event.seq, event.ref_name]
      // Only maintainers can move main. A delayed notification can describe
      // an older revision, so check existence in the audit, not against a receipt.
      if (event.ref_name === 'refs/heads/main' && event.new_oid !== '0'.repeat(40)) {
        done.push(key)
        continue
      }
      const row = receipts.find((r) => r.ref === event.ref_name)
      const expected = row?.oid
      if (
        !expected ||
        expected !== event.new_oid ||
        event.old_oid !== '0'.repeat(40) ||
        row?.state === 'held' ||
        row?.id !== event.correlation_id
      ) {
        held.push(key)
        conflicts.push({
          ref: event.ref_name,
          observed: event.new_oid,
          expected: expected ?? null,
          reason: 'event_mismatch',
        })
      } else done.push(key)
      if (row?.state === 'admitted') work.add(row.id)
    }
    await this.conflicts.recordMany(mission, conflicts)
    for (const [state, keys] of [
      ['held', held],
      ['processed', done],
    ] as const) {
      if (!keys.length) continue
      await db
        .from('git_events')
        .where({ mission, repo: m.repo, state: 'pending' })
        .whereIn(['seq', 'ref_name'], keys)
        .update({ state })
    }
    let published = 0
    for (const id of work) {
      try {
        const result = await this.publications.finalize(m, id)
        if (result.state === 'published') published++
      } catch {
        logger.error({ mission, id }, 'Indexing failed, will retry')
      }
    }
    return { events: events.length, published, mismatched: held.length > 0 }
  }

  // The audit uses bounded pages and separate cursors in both directions.
  // Never infer ownership from a ref or overwrite divergent data.
  async #audit(m: Mission) {
    const mission = m.slug
    const afterName = m.auditAfter ?? ''
    const from = Number(m.auditFrom ?? 1)
    // Collect expectations first. A concurrent publication cannot be declared
    // missing by comparing a new receipt with an older repository snapshot.
    const indexed =
      m.auditSeen === '~'
        ? []
        : await db
            .from('publications')
            .where({ mission, state: 'published' })
            .where('ref', '>', m.auditSeen ?? '')
            .orderBy('ref')
            .limit(16)
            .select('ref', 'oid')
    if (!m.auditSeen) indexed.unshift({ ref: 'refs/heads/main', oid: null })
    const raw = await this.git.request<unknown>('/_swarm/audit', {
      repo: m.repo,
      after: afterName,
      from,
      check: indexed.map((p) => p.ref),
    })
    const page = await auditValidator.validate(raw)
    const { events } = await eventsValidator.validate(raw)
    if (page.through < from - 1 || (page.refs.length && page.refs[0].name <= afterName))
      throw new Error('Invalid audit range')
    if (page.repo !== m.repo || page.checked.some((r, i) => r.name !== indexed[i]?.ref))
      throw new Error('Invalid audit readback')
    if (events.some((e) => e.repo !== m.repo)) throw new Error('Backfill scope mismatch')
    await this.ingest(events)
    const known = await db
      .from('publications')
      .where({ mission })
      .whereIn('state', ['admitted', 'published', 'held'])
      .whereIn(
        'ref',
        page.refs.map((r) => r.name)
      )
      .select('ref', 'oid')
    const issues = page.refs.filter(
      (r) => r.name !== 'refs/heads/main' && !known.some((p) => p.ref === r.name && p.oid === r.oid)
    )
    await this.conflicts.recordMany(
      mission,
      issues.map((issue) => ({
        ref: issue.name,
        observed: issue.oid,
        reason: 'unmatched_ref',
        expected: known.find((r) => r.ref === issue.name)?.oid ?? null,
      }))
    )
    const mismatches = []
    for (const [i, { name, oid: observed }] of page.checked.entries()) {
      const expected = indexed[i].oid
      if (name === 'refs/heads/main' ? observed !== null : observed === expected) continue
      if (expected !== null) issues.push({ name, oid: expected })
      mismatches.push({ ref: name, observed, expected })
    }
    // Only an explicit null confirms absence. Hold proven discrepancies once
    // and leave both cursors unchanged if the reply ended partway through.
    await this.conflicts.hold(m, mismatches)
    if (mismatches.some((r) => r.ref === 'refs/heads/main'))
      throw new Error('Missing mission instructions, mission disabled')
    if (page.checked.length !== indexed.length) throw new Error('Incomplete audit readback')
    // A completed side stays exhausted until both comparisons and the WAL
    // are done. Otherwise differently sized pages restart each other forever.
    const after = page.refs.length === 100 ? page.refs.at(-1)!.name : '~'
    const seen = indexed.length === (m.auditSeen ? 16 : 17) ? indexed.at(-1)!.ref : '~'
    const more = after !== '~' || seen !== '~' || page.through < page.head
    await m.advanceAudit(more ? { after, seen, from: page.through + 1 } : null)
    return { issues, more }
  }

  async reconcile(m: Mission, forceAudit = false) {
    const mission = m.slug
    let bridge = false
    let gap: number[] | undefined
    try {
      const raw = await this.git.request<unknown>('/_events/notify', {
        key: `${swarm.prefix}repos/${m.repo}/manifest.pb`,
      })
      const { reports } = await bridgeValidator.validate({ reports: raw })
      const report = reports.find((r) => r.repo === m.repo)
      bridge = Boolean(report)
      gap = report?.gap
      if (gap) logger.error({ mission, gap }, 'WAL retention gap')
    } catch {
      logger.warn({ mission }, 'WalGit bridge unavailable')
    }
    // The bridge may have acknowledged the gap. Persist the audit request
    // before expiry, promotions or inbox processing can fail.
    // A fresh gap can hide a ref behind a previously saved cursor.
    if (gap) m = await m.startAudit(true)
    else if (forceAudit && !m.auditFrom) m = await m.startAudit()
    const expired = await this.coordination.expire(m)
    await this.promotions.drain(m)
    const processed = await this.#drain(m)
    if (processed.mismatched && !m.auditFrom) m = await m.startAudit()
    const audit = m.auditFrom ? await this.#audit(m) : null
    let maintenance: unknown
    if (bridge && m.dirty && !audit?.more) {
      try {
        maintenance = await this.git.request('/_swarm/maintain', { repo: m.repo })
        await m.clearDirty()
      } catch {
        logger.warn({ mission }, 'WalGit maintenance needs retry')
      }
    }
    const waiting = await db
      .from('publications')
      .where({ mission, state: 'admitted' })
      .count('* as count')
      .min('admitted_at as oldest')
      .first()
    const conflicts = await db.from('git_conflicts').where({ mission }).count('* as count').first()
    const verification = await this.artifacts.batch(m)
    const collected = await this.artifacts.collect(m)
    const embedded = await this.embeddings.batch(m)
    const service = await m.service()
    await service.progress?.refresh(mission)
    const backlog = await db
      .from('artifacts')
      .where({ mission })
      .whereIn('state', ['pending', 'verifying', 'failed', 'deleting'])
      .groupBy('state')
      .select('state')
      .count('* as count')
      .min('created_at as oldest')
    logger.info(
      {
        mission,
        bridge,
        gap,
        expired,
        processed,
        maintenance: Boolean(maintenance),
        waiting,
        conflicts: Number(conflicts?.count),
        backlog,
        verification,
        collected,
        embedded,
      },
      'Mission reconciliation'
    )
    return {
      mission,
      bridge,
      gap,
      audit,
      expired,
      collected,
      embedded,
      verification,
      ...processed,
      waiting,
      conflicts: Number(conflicts?.count),
      maintenance,
    }
  }
}
