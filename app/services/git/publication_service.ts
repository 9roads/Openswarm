import editor from '#config/editor'
import { inject } from '@adonisjs/core'
import db from '@adonisjs/lucid/services/db'
import type Mission from '#models/mission'
import SwarmException from '#exceptions/swarm_exception'
import type { Actor, Attempt, Publication, Published, Trx } from '#types/swarm'
import type { PushRequest } from '#validators/publication'
import { digest, reference } from '#lib/protocol'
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
    const p: Publication = await db.transaction(async (trx) => {
      await m.lock(trx, actor)
      const old: Publication = await trx
        .from('publications')
        .where({ mission, owner: actor.owner, request_key: requestKey })
        .forUpdate()
        .first()
      if (old && old.fingerprint !== fingerprint) throw new SwarmException('key_reused')
      if (old && ['published', 'held', 'rejected'].includes(old.state)) return old
      const origin = await trx
        .from('contributions')
        .where({ mission, oid: base, visible: true })
        .first()
      if (!origin || oid === m.seed || oid === base) throw new SwarmException('invalid_parent', 422)
      const a: Attempt = await trx
        .from('attempts')
        .where({ mission, id: attempt, ...actor, generation })
        .forUpdate()
        .first()
      if (!a || a.tip !== base || !(await this.coordination.current(trx, mission, a))) {
        throw new SwarmException('lease_lost')
      }
      const transfer =
        service.filePolicy && old?.state !== 'admitted'
          ? await this.transfers.forTicket(m, actor, request, trx)
          : null
      if (old?.state === 'requested' && transfer !== old.transfer)
        throw new SwarmException('manifest_mismatch', 422)
      const expiresAt = trx.raw("clock_timestamp()+interval '3 minutes'")
      if (old) {
        const [updated] = await trx
          .from('publications')
          .where({ mission, id: old.id })
          .update({ expires_at: expiresAt })
          .returning('*')
        return updated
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
          ref: reference(oid, m.seed),
          expires_at: expiresAt,
          action,
        })
        .returning('*')
      return created
    })
    if (p.state === 'published' && p.receipt) return p.receipt
    if (!['requested', 'admitted'].includes(p.state)) throw new SwarmException(p.error ?? p.state)
    return {
      id: p.id,
      state: p.state,
      ref: p.ref,
      oid: p.oid,
      expiresAt: p.expires_at,
      ticket: this.git.ticket(m, p, service.files, service.filePolicy),
    }
  }

  async status(m: Mission, owner: number, id: string) {
    const p: Publication = await db
      .from('publications')
      .where({ mission: m.slug, id, owner })
      .first()
    if (!p) throw new SwarmException('unknown_push', 404)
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

  async finalize(m: Mission, id: string, owner?: number): Promise<Record<string, unknown>> {
    const mission = m.slug
    const service = await m.service()
    const key = owner === undefined ? { mission, id } : { mission, id, owner }
    const p: Publication = await db.from('publications').where(key).first()
    if (!p) throw new SwarmException('unknown_push', 404)
    if (p.state === 'published' || p.state === 'held' || p.state === 'rejected')
      return this.status(m, p.owner, id)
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
      const admitted = await db
        .from('publications')
        .where({ mission, oid: p.oid })
        .whereIn('state', ['admitted', 'published', 'held'])
        .first()
      if (admitted && admitted.owner === p.owner && admitted.fingerprint === p.fingerprint) {
        if (admitted.state === 'admitted') return this.finalize(m, admitted.id, p.owner)
        return this.status(m, p.owner, admitted.id)
      }
      if (!admitted) await this.conflicts.record(mission, p.ref, actual, null, 'unattributed')
      return { ...pending, state: 'unattributed', retry: 'review' }
    }
    const verified = actual === p.oid ? service.verify(p.submission) : null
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
      const targets = [...new Set([row.base, ...record.links.map((link) => link.target)])]
      const eligible = await trx
        .from('contributions')
        .where({ mission, visible: true })
        .whereIn('oid', targets)
        .count('* as n')
        .first()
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
            data: { kind: record.kind, outcome: verdict.outcome },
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
      await trx.from('screenings').where({ mission, id, state: 'approved' }).update({
        state: 'published',
        snapshot: null,
      })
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
