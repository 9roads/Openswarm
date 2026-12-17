import app from '@adonisjs/core/services/app'
import db from '@adonisjs/lucid/services/db'
import { MissionSchema } from '#database/schema'
import SwarmException from '#exceptions/swarm_exception'
import { missionServices } from '#start/missions'
import type { Actor, MissionService, Trx } from '#types/swarm'

export default class Mission extends MissionSchema {
  declare slug: keyof typeof missionServices

  static async registered(repos?: string[]) {
    const query = Mission.query()
      .where('enabled', true)
      .whereIn('slug', Object.keys(missionServices))
    if (repos) query.whereIn('repo', repos)
    const missions = await query.orderBy('slug')
    if (repos && missions.length !== repos.length) throw new SwarmException('unknown_mission', 404)
    return missions
  }

  static async resolve(key: { repo: string } | { slug: string }) {
    const mission = await Mission.query().where(key).where('enabled', true).first()
    if (!mission || !Object.hasOwn(missionServices, mission.slug))
      throw new SwarmException('unknown_mission', 404)
    return mission
  }

  async service(): Promise<MissionService> {
    if (!this.enabled || !Object.hasOwn(missionServices, this.slug))
      throw new SwarmException('unknown_mission', 404)
    const Service = missionServices[this.slug]
    return app.container.make(Service)
  }

  // Serializes feed assignment and eligibility changes. Always acquire this
  // lock before publications, tasks, owners and slots. Never do I/O under it.
  async lock(trx: Trx, actor?: Actor) {
    const active = await trx
      .from('missions')
      .where({
        slug: this.slug,
        repo: this.repo,
        enabled: true,
        version: this.version,
        seed: this.seed,
      })
      .forUpdate()
      .first()
    if (!active) throw new SwarmException('mission_changed', 409)
    if (actor && !(await this.canWrite(trx, actor))) throw new SwarmException('revoked', 403)
    return active
  }

  async canWrite(trx: Trx, actor: Actor) {
    const account = await trx
      .from('owners')
      .where({ id: actor.owner, suspended: false })
      .forUpdate()
      .first()
    if (!account || (await this.isSuspended(actor.owner, trx))) return false
    return Boolean(
      await trx
        .from('agents')
        .where({ id: actor.agent, owner: actor.owner })
        .whereNull('revoked_at')
        .forUpdate()
        .first()
    )
  }

  async isSuspended(owner: number, trx?: Trx) {
    return Boolean(
      await (trx ?? db).from('mission_suspensions').where({ mission: this.slug, owner }).first()
    )
  }

  async reserveArtifactBytes(trx: Trx, size: number) {
    const [updated] = await trx
      .from('missions')
      .where('slug', this.slug)
      .where('artifact_bytes', '<=', 10 * 1024 ** 3 - size)
      .update({ artifact_bytes: trx.raw('artifact_bytes + ?', [size]) })
      .returning('slug')
    if (!updated) throw new SwarmException('artifact_quota', 429)
  }

  async disable(trx: Trx) {
    await trx.from('missions').where('slug', this.slug).update({ enabled: false })
  }

  async markDirty(trx: Trx) {
    await trx.from('missions').where('slug', this.slug).update({ dirty: true })
  }

  async clearDirty() {
    await db
      .from('missions')
      .where({ slug: this.slug, next_seq: this.nextSeq })
      .update({ dirty: false })
  }

  async startAudit() {
    await db
      .from('missions')
      .where('slug', this.slug)
      .whereNull('audit_from')
      .update({ audit_from: 1 })
    return Mission.resolve({ slug: this.slug })
  }

  async advanceAudit(cursor: { after: string; seen: string; from: number } | null) {
    await db
      .from('missions')
      .where({
        slug: this.slug,
        audit_after: this.auditAfter,
        audit_seen: this.auditSeen,
        audit_from: this.auditFrom,
      })
      .update({
        audit_after: cursor?.after ?? null,
        audit_seen: cursor?.seen ?? null,
        audit_from: cursor?.from ?? null,
      })
  }

  async emit(trx: Trx, type: string, entity: string, data: Record<string, unknown> = {}) {
    return this.emitMany(trx, [{ type, entity, data }])
  }

  async emitMany(
    trx: Trx,
    events: { type: string; entity: string; data?: Record<string, unknown> }[]
  ) {
    if (!events.length) return
    const [{ next_seq: seq }] = await trx
      .from('missions')
      .where('slug', this.slug)
      .update({ next_seq: trx.raw('next_seq + ?', [events.length]) })
      .returning('next_seq')
    const first = BigInt(seq) - BigInt(events.length - 1)
    await trx.table('mission_events').multiInsert(
      events.map(({ type, entity, data }, i) => ({
        mission: this.slug,
        seq: String(first + BigInt(i)),
        type,
        entity,
        data: data ?? {},
      }))
    )
  }
}
