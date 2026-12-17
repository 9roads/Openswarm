import db from '@adonisjs/lucid/services/db'
import type Mission from '#models/mission'
import SwarmException from '#exceptions/swarm_exception'
import type { Actor, Published, Trx } from '#types/swarm'
import type { Moderation } from '#validators/moderation'

export default class ModerationService {
  // The caller holds the mission lock. Retain the attempt for idempotent
  // retries and for any Git operation already in flight.
  async #revoke(trx: Trx, mission: string, subject: { owner: number } | { task: string }) {
    const active = trx.from('attempts').where({ mission, ...subject, outcome: 'active' })
    await trx
      .from('task_slots')
      .where({ mission })
      .whereNull('completed_by')
      .whereIn('attempt', active.clone().select('id'))
      .update({ attempt: null, expires_at: null })
    await active.update({ outcome: 'owner' in subject ? 'suspended' : 'expired' })
  }

  async record(m: Mission, actor: Actor, input: Moderation) {
    const { action, reason } = input
    const mission = m.slug
    const oid = 'oid' in input ? input.oid : undefined
    if (oid === m.seed) throw new SwarmException('invalid_moderation', 422)
    return db.transaction(async (trx) => {
      await m.lock(trx, actor)
      const moderator = await trx.from('owners').where({ id: actor.owner, moderator: true }).first()
      if (!moderator) throw new SwarmException('not_moderator', 403)
      let owner: number | undefined
      if ('handle' in input) {
        const target = await trx.from('owners').where('handle', input.handle).first()
        if (!target || target.moderator) throw new SwarmException('invalid_owner', 422)
        owner = target.id
        const key = { mission, owner }
        if (action === 'suspend') {
          await trx
            .table('mission_suspensions')
            .insert(key)
            .onConflict(['mission', 'owner'])
            .ignore()
          await this.#revoke(trx, mission, { owner: target.id })
        } else {
          await trx.from('mission_suspensions').where(key).delete()
        }
      } else {
        const target = await trx.from('contributions').where({ mission, oid }).forUpdate().first()
        if (!target) throw new SwarmException('unknown_contribution', 404)
        if (
          action === 'restore' &&
          (await trx
            .from('publications')
            .where({ mission, id: target.push, state: 'held' })
            .first())
        )
          throw new SwarmException('ref_conflict')
        const update =
          action === 'resolve' ? { disputed: false } : { visible: action === 'restore' }
        await trx.from('contributions').where({ mission, oid }).update(update)
        if (action === 'resolve') {
          const [review] = await trx
            .from('tasks')
            .where({ mission, origin: oid, rule: 'review', dedupe: 'review:' + oid })
            .update({
              status: trx.raw("CASE WHEN status='open' THEN 'resolved' ELSE status END"),
              dedupe: trx.raw("'resolved:' || id::text"),
            })
            .returning('id')
          if (review) await this.#revoke(trx, mission, { task: review.id })
        }
      }
      const [event] = await trx
        .table('moderation_events')
        .insert({ mission, actor: actor.owner, action, oid, owner, reason })
        .returning('id')
      // Never publish the moderation reason, the subject's handle or restricted OID.
      await m.emit(trx, 'policy_changed', String(event.id))
      return { id: event.id, action }
    })
  }

  async dispute(c: Published, trx: Trx, targets: string[]) {
    const mission = c.mission.slug
    await trx
      .from('contributions')
      .where({ mission })
      .whereIn('oid', targets)
      .update({ disputed: true })
    await trx
      .table('moderation_events')
      .multiInsert(
        targets.map((oid) => ({ mission, oid, actor: c.owner, reason: c.oid, action: 'disputed' }))
      )
  }
}
