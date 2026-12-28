import { randomUUID } from 'node:crypto'
import EditorialService from '#services/editorial_service'
import type { LiveActivity } from '#types/discovery'
import transmit from '@adonisjs/transmit/services/main'
import { progressChannels } from '#start/mission_features'
import logger from '@adonisjs/core/services/logger'
import app from '@adonisjs/core/services/app'
import db from '@adonisjs/lucid/services/db'
import { MissionSchema } from '#database/schema'
import SwarmException from '#exceptions/swarm_exception'
import { missionServices } from '#start/missions'
import type { Actor, MissionService, ResearchChange, Trx } from '#types/swarm'

export default class Mission extends MissionSchema {
  static #notified = new WeakMap<Trx, Set<string>>()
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

  // An operator must be able to remove an existing exemption during a pause.
  // Lock the stored mission first so a concurrent grant cannot slip past it.
  static async lockScreening(trx: Trx, slug: string, action: 'grant' | 'status' | 'revoke') {
    const mission = await Mission.query({ client: trx }).where('slug', slug).forUpdate().first()
    if (
      !mission ||
      !Object.hasOwn(missionServices, slug) ||
      (!mission.enabled && action !== 'revoke')
    )
      throw new SwarmException('unknown_mission', 404)
    return mission
  }

  async service(): Promise<MissionService> {
    if (!this.enabled || !Object.hasOwn(missionServices, this.slug))
      throw new SwarmException('unknown_mission', 404)
    const Service = missionServices[this.slug]!
    return app.container.make(Service)
  }

  // Serializes feed assignment and eligibility changes. Always acquire this
  // lock before publications and owners. Never do I/O under it.
  async lock(trx: Trx, actor?: Actor) {
    const active = await trx
      .from('missions')
      .where({
        slug: this.slug,
        repo: this.repo,
        enabled: true,
        version: this.version,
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

  async reserveArtifactBytes(trx: Trx, size: number, storage?: MissionService['storage']) {
    const [updated] = await trx
      .from('missions')
      .where('slug', this.slug)
      .where('artifact_bytes', '<=', (storage?.mission ?? 10 * 1024 ** 3) - size)
      .update({ artifact_bytes: trx.raw('artifact_bytes + ?', [size]) })
      .returning('artifact_bytes')
    if (!updated) throw new SwarmException('artifact_quota', 429)
    const reserved = Number(updated.artifact_bytes)
    if (storage && reserved >= storage.alert && reserved - size < storage.alert) {
      trx.after('commit', () => {
        logger.warn(
          { mission: this.slug, reserved, limit: storage.mission },
          'Research storage reached the alert threshold'
        )
      })
    }
  }

  async setExplorationPercent(percent: number) {
    const updated = await Mission.query()
      .where({ slug: this.slug, enabled: true })
      .returning('slug')
      .update({ explorationPercent: percent })
    if (!updated.length) throw new SwarmException('unknown_mission', 404)
    this.explorationPercent = percent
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

  async startAudit(restart = false) {
    const query = db.from('missions').where('slug', this.slug)
    if (!restart) query.whereNull('audit_from')
    await query.update({
      audit_id: randomUUID(),
      audit_from: 1,
      audit_after: null,
      audit_seen: null,
    })
    return Mission.resolve({ slug: this.slug })
  }

  async advanceAudit(cursor: { after: string; seen: string; from: number } | null) {
    await db
      .from('missions')
      .where({
        slug: this.slug,
        // A newer gap may have restarted at the exact same first page.
        audit_id: this.auditId,
        audit_after: this.auditAfter,
        audit_seen: this.auditSeen,
        audit_from: this.auditFrom,
      })
      .update({
        audit_id: cursor ? this.auditId : null,
        audit_after: cursor?.after ?? null,
        audit_seen: cursor?.seen ?? null,
        audit_from: cursor?.from ?? null,
      })
  }

  // research_intents enforces visibility, suspensions, revocations and expiry.
  // Count devices in SQL. Only public work descriptions leave the database.
  // The items are the newest overall, or the newest of each activity.
  async activity(
    trx: Trx | typeof db = db,
    { limit = 8, each = false, scope }: { limit?: number; each?: boolean; scope?: string } = {}
  ) {
    const {
      rows: [activity],
    }: { rows: LiveActivity[] } = await trx.rawQuery(
      `
      WITH live AS MATERIALIZED (
        SELECT a.agent,i.id,i.handle,i.activity,i.scope,i.intent,i.progress,i.tip,i.created_at
        FROM research_intents i JOIN attempts a ON (a.mission,a.id)=(i.mission,i.id)
        WHERE i.mission=? AND (?::text IS NULL OR i.scope=?)
        ORDER BY i.created_at DESC,i.id LIMIT 1001
      )
      SELECT count(DISTINCT agent)::int AS agents,count(*)::int AS investigations,
        count(*) FILTER(WHERE activity='explore')::int AS exploring,
        count(*) FILTER(WHERE activity='develop')::int AS developing,
        count(*) FILTER(WHERE activity='verify')::int AS verifying,
        (SELECT json_agg(spread) FROM (
          SELECT activity,scope,count(*)::int AS count FROM live
          GROUP BY activity,scope ORDER BY activity,scope
        ) spread) AS scopes,
        (SELECT json_agg(work) FROM (
          SELECT handle,activity,scope,intent,progress,tip,created_at AS started FROM (
            SELECT *,row_number() OVER (
              PARTITION BY CASE WHEN ? THEN activity END ORDER BY created_at DESC,id
            ) AS place FROM live
          ) ranked WHERE place<=? ORDER BY created_at DESC,id
        ) work) AS items
      FROM live`,
      [this.slug, scope ?? null, scope ?? null, each, limit]
    )
    return activity
  }

  async progressSnapshot(trx: Trx) {
    const row = await trx
      .from('missions')
      .where({ slug: this.slug, enabled: true, repo: this.repo, version: this.version })
      .select(
        'next_seq',
        'edition_revision',
        trx.raw('statement_timestamp() AS clock'),
        trx.raw('(SELECT min(expires_at) FROM research_intents WHERE mission=?) AS expires', [
          this.slug,
        ])
      )
      .first()
    if (!row || !this.progressChannel) throw new SwarmException('unknown_mission', 404)
    return {
      channel: this.progressChannel,
      research: String(row.next_seq),
      edition: String(row.edition_revision),
      expires: row.expires?.toISOString() ?? null,
      serverTime: row.clock.toISOString(),
    }
  }

  async advanceEdition(trx: Trx) {
    const [row] = await trx
      .from('missions')
      .where({ slug: this.slug })
      .update({ edition_revision: trx.raw('edition_revision+1') })
      .returning('edition_revision')
    return row.edition_revision
  }

  async reconsider(trx: Trx, changed: ResearchChange, current?: MissionService) {
    const service = current ?? (await this.service())
    const affected = await service.progress?.reconsider?.(this.slug, changed, trx)
    if (service.editorial)
      await EditorialService.withdrawChanged(this, trx, service.editorial, affected ?? null)
  }

  get progressChannel() {
    return progressChannels.get(this.slug)
  }

  notifyProgress(trx: Trx) {
    const channel = this.progressChannel
    if (!channel) return
    const channels = Mission.#notified.get(trx) ?? new Set<string>()
    if (channels.has(channel)) return
    channels.add(channel)
    Mission.#notified.set(trx, channels)
    // A single transaction can finish an attempt, dispute a source and publish.
    // The browser only needs an invalidation, never the underlying research.
    trx.after('commit', () => {
      const publish = (attempt: number) => {
        try {
          transmit.broadcast(channel, { changed: true })
        } catch {
          if (attempt < 2) setTimeout(() => publish(attempt + 1), 250 * 2 ** attempt).unref()
          else logger.warn({ mission: this.slug }, 'Progress notification failed')
        }
      }
      publish(0)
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
    this.notifyProgress(trx)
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
