import editor from '#config/editor'
import { inject } from '@adonisjs/core'
import db from '@adonisjs/lucid/services/db'
import type Mission from '#models/mission'
import SwarmException from '#exceptions/swarm_exception'
import type { Actor, Attempt, Publication, Published, Trx } from '#types/swarm'
import type { PushRequest } from '#validators/publication'
import { digest, reference, sourceIds } from '#lib/protocol'
import WalgitService from '#services/git/walgit_service'
import ScreeningService from '#services/screening_service'
import ModerationService from '#services/moderation_service'
import ConflictService from '#services/git/conflict_service'
import ProjectionService from '#services/git/projection_service'
import LfsTransferService from '#services/lfs_transfer_service'
import CoordinationService from '#services/coordination_service'

@inject()
export default class PublicationService {
  constructor(
    private git: WalgitService,
    private screening: ScreeningService,
    private moderation: ModerationService,
    private conflicts: ConflictService,
    private projection: ProjectionService,
    private transfers: LfsTransferService,
    private coordination: CoordinationService
  ) {}

  // The client may have lost the ID before saving the grant. Return its
  // exact receipt without extending or signing a ticket if writes are blocked.
  #blockedReceipt(old: Publication | undefined, code: string, status = 409) {
    if (!old) throw new SwarmException(code, status)
    return { publication: old, error: code }
  }

  async authorize(m: Mission, actor: Actor, request: PushRequest) {
    if (editor.screening.has(m.slug) || request.snapshot)
      throw new SwarmException('screening_required', 409)
    const service = await m.service()
    const mission = m.slug
    const { attempt, base, tip: oid, generation, key: requestKey } = request
    const action = request.complete ? 'complete' : 'publish'
    const fingerprint = digest(
      JSON.stringify([actor.agent, attempt, generation, base, oid, action])
    )
    const { publication: p, error } = await db.transaction(async (trx) => {
      await m.lock(trx, actor)
      const old: Publication | undefined = await trx
        .from('publications')
        .where({ mission, owner: actor.owner, request_key: requestKey })
        .forUpdate()
        .first()
      if (old && old.fingerprint !== fingerprint) throw new SwarmException('key_reused')
      if (old && ['published', 'held', 'rejected'].includes(old.state))
        return { publication: old, error: old.error }
      if (base !== null) {
        const origin = await trx
          .from('contributions')
          .where({ mission, oid: base, visible: true })
          .select('oid')
          .first()
        if (!origin) return this.#blockedReceipt(old, 'invalid_parent', 422)
      }
      const a: Attempt = await trx
        .from('attempts')
        .where({ mission, id: attempt, ...actor, generation })
        .forUpdate()
        .first()
      if (!a || a.tip !== base || !(await this.coordination.current(trx, mission, a))) {
        return this.#blockedReceipt(old, 'lease_lost')
      }
      let transfer: string | null = null
      if (service.filePolicy) {
        try {
          transfer = await this.transfers.forTicket(m, actor, request, trx)
        } catch (reason) {
          if (
            old &&
            reason instanceof SwarmException &&
            reason.code &&
            ['lfs_writes_paused', 'transfer_required', 'unverified_artifact'].includes(reason.code)
          )
            return this.#blockedReceipt(old, reason.code)
          throw reason
        }
      }
      if (old && transfer !== old.transfer) throw new SwarmException('manifest_mismatch', 422)
      const expiresAt = trx.raw("clock_timestamp()+interval '3 minutes'")
      if (old) {
        const [updated] = await trx
          .from('publications')
          .where({ mission, id: old.id })
          .update({ expires_at: expiresAt })
          .returning('*')
        return { publication: updated as Publication, error: null }
      }
      const [created] = await trx
        .table('publications')
        .insert({
          mission,
          ...actor,
          transfer,
          request_key: requestKey,
          fingerprint,
          attempt,
          generation,
          base,
          oid,
          ref: reference(oid),
          expires_at: expiresAt,
          action,
        })
        .returning('*')
      return { publication: created as Publication, error: null }
    })
    if (p.state === 'published' && p.receipt) return p.receipt
    if (error || !['requested', 'admitted'].includes(p.state))
      return { id: p.id, state: p.state, oid: p.oid, error }
    return {
      id: p.id,
      state: p.state,
      ref: p.ref,
      oid: p.oid,
      expiresAt: p.expires_at,
      ticket: this.git.ticket(m, p, service.files, service.filePolicy),
    }
  }

  async status(m: Mission, actor: Actor, id: string) {
    const p: Publication = await db
      .from('publications')
      .where({ mission: m.slug, id, ...actor })
      .first()
    if (!p) throw new SwarmException('unknown_push', 404)
    return this.#receipt(p)
  }

  // The account may close a previous device's interrupted direct push only
  // after its exact attempt has settled and the tip is still public.
  async recoverPublished(m: Mission, actor: Actor, id: string, attempt: string) {
    const key = { mission: m.slug, id }
    const p: Publication | null = await db
      .from('publications')
      .where({ ...key, attempt, owner: actor.owner, state: 'published' })
      .whereNotExists(db.from('screenings').select('id').where(key))
      .select('oid', 'generation', 'receipt')
      .first()
    if (p?.receipt?.visible !== true) throw new SwarmException('unknown_push', 404)
    const result = await this.coordination.settlement(m, actor, attempt, { base: p.oid })
    if (!result.settled || result.generation !== p.generation)
      throw new SwarmException('unknown_push', 404)
    return { id, oid: p.oid, state: 'published', visible: true, completion: p.receipt.completion }
  }

  #receipt(p: Publication) {
    const { id } = p
    if (p.state === 'held') return { id, state: p.state, oid: p.oid, error: p.error }
    return (
      p.receipt ?? {
        id,
        state: p.state,
        oid: p.oid,
        ref: p.ref,
        error: p.error,
        expiresAt: p.expires_at,
      }
    )
  }

  async finalize(m: Mission, id: string, actor?: Actor): Promise<Record<string, unknown>> {
    const mission = m.slug
    const p: Publication = await db
      .from('publications')
      .where({ mission, id, ...actor })
      .first()
    if (!p) throw new SwarmException('unknown_push', 404)
    if (p.state === 'published' || p.state === 'held' || p.state === 'rejected')
      return this.#receipt(p)
    const pending = {
      id,
      state: p.state,
      oid: p.oid,
    }
    // Only the exact stored name can confirm a receipt. A timeout is not
    // absence. A requested ticket is not proof of ownership.
    let actual: string | null
    try {
      actual = await this.git.ref(m.repo, p.ref)
    } catch {
      return { ...pending, retry: 'confirm' }
    }
    if (actual === null) return { ...pending, retry: 'push_same_tip' }
    if (!p.submission || p.state !== 'admitted') {
      const admitted: Publication | null = await db
        .from('publications')
        .where({ mission, oid: p.oid })
        .whereIn('state', ['admitted', 'published', 'held'])
        .first()
      if (
        admitted &&
        admitted.owner === p.owner &&
        admitted.agent === p.agent &&
        admitted.ref === p.ref &&
        admitted.fingerprint === p.fingerprint
      ) {
        if (admitted.state !== 'admitted') return this.#receipt(admitted)
        if (admitted.submission) return this.#publish(m, admitted, actual)
      }
      if (!admitted) await this.conflicts.record(mission, p.ref, actual, null, 'unattributed')
      return { ...pending, state: 'unattributed', retry: 'review' }
    }
    return this.#publish(m, p, actual)
  }

  async #publish(m: Mission, p: Publication, actual: string) {
    const service = await m.service()
    const { id, mission, owner, agent } = p
    const key = { mission, id, owner, agent }
    const verified = actual === p.oid && p.submission ? service.verify(p.submission) : null
    return db.transaction(async (trx) => {
      await m.lock(trx)
      const row: Publication = await trx.from('publications').where(key).forUpdate().first()
      if (row.state !== 'admitted')
        return row.state === 'published' && row.receipt
          ? row.receipt
          : { id, state: row.state, error: row.error }
      if (!verified || !row.submission || row.tree !== p.tree) {
        const receipt = { id, state: 'held', oid: p.oid, error: 'ref_conflict' }
        await trx
          .from('publications')
          .where(key)
          .update({ state: 'held', receipt, error: 'ref_conflict' })
        await this.screening.reject(trx, mission, id, 'held', 'Git reference conflict')
        await this.conflicts.record(mission, p.ref, actual, p.oid, 'ref_conflict', trx)
        await m.emit(trx, 'conflict', id)
        return receipt
      }
      const c: Published = {
        ...row.submission,
        mission: m,
        owner: row.owner,
        oid: row.oid,
        verdict: verified,
      }
      const { record, digests, verdict } = c
      const targets = sourceIds(row.base, record.links)
      const eligible = targets.length
        ? await trx
            .from('contributions')
            .where({ mission, visible: true })
            .whereIn('oid', targets)
            .count('* as n')
            .first()
        : { n: 0 }
      const visible = (await m.canWrite(trx, row)) && Number(eligible?.n) === targets.length
      await this.projection.index(trx, row, c, visible)
      await trx.table('evaluations').insert({
        mission,
        oid: p.oid,
        owner: p.owner,
        authority: 'automatic',
        ...verdict,
        input_digest: digest(JSON.stringify(digests)),
        evidence_digest: digest(JSON.stringify(verdict.evidence)),
      })
      let completion = 'restricted'
      if (visible) {
        completion = await this.coordination.advance(trx, p, c)
        await service.onPublished(c, trx)
        const corrections = await this.#corrections(c, trx)
        await m.reconsider(trx, [p.oid, ...corrections.map((e) => e.entity)], service)
        await m.emitMany(trx, [
          ...corrections,
          {
            type: 'published',
            entity: p.oid,
            data: { types: record.types, outcome: verdict.outcome },
          },
        ])
      } else {
        await service.progress?.reconsider?.(mission, [p.oid], trx)
      }
      const receipt = {
        id,
        state: 'published',
        oid: p.oid,
        ref: p.ref,
        owner: p.owner,
        visible,
        completion,
        verdict: verdict.outcome,
        measured: verdict.measured,
      }
      await trx
        .from('publications')
        .where(key)
        .update({
          state: 'published',
          receipt,
          published_at: trx.raw(
            '(SELECT created_at FROM contributions WHERE mission=? AND oid=?)',
            [mission, row.oid]
          ),
        })
      const screened = await trx
        .from('screenings')
        .where({ mission, id, state: 'approved' })
        .update({
          state: 'published',
          snapshot: null,
        })
      if (screened && row.action === 'complete' && completion !== 'completed') {
        // A final receipt ends screening even if a source was restricted
        // after admission or the parent could no longer advance this attempt.
        await trx
          .from('attempts')
          .where({ mission, id: row.attempt, generation: row.generation, outcome: 'screening' })
          .update({ outcome: 'released' })
      }
      if (screened && row.action === 'publish') {
        // A trusted child never approves its private parent. Only the exact
        // parent's publication can make that child eligible for promotion.
        await trx
          .from('screenings')
          .where({ mission, parent: id, state: 'pending', owner: row.owner, agent: row.agent })
          .whereRaw("snapshot->>'screeningGrant' IS NOT NULL")
          .whereRaw('expires_at > clock_timestamp()')
          .update({ state: 'approved', decided_at: trx.raw('clock_timestamp()') })
      }
      await m.markDirty(trx)
      return receipt
    })
  }

  async #corrections(c: Published, trx: Trx) {
    const disputed = c.record.links
      .filter((l) => ['corrects', 'refutes'].includes(l.relation))
      .map((l) => l.target)
    if (!disputed.length) return []
    const targets = [...new Set(disputed)]
    await this.moderation.dispute(c, trx, targets)
    return targets.map((entity) => ({ type: 'disputed', entity, data: { by: c.oid } }))
  }
}
