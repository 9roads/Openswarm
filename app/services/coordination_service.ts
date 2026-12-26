import db from '@adonisjs/lucid/services/db'
import type Mission from '#models/mission'
import swarm from '#config/swarm'
import SwarmException from '#exceptions/swarm_exception'
import { isDeepStrictEqual } from 'node:util'
import type { Actor, Attempt, Publication, Published, Trx } from '#types/swarm'
import type { AttemptInput, SettlementQuery } from '#validators/attempt'

export default class CoordinationService {
  // Both entry points hold the owner lock. Every agent and mission shares
  // this budget, including accounts exempt from screening.
  async #atCapacity(trx: Trx, owner: number) {
    const active = await trx
      .from('attempts')
      .where({ owner, outcome: 'active' })
      .whereRaw('expires_at > clock_timestamp()')
      .count('* as n')
      .first()
    return Number(active?.n) >= swarm.activeAttemptsPerOwner
  }

  async start(m: Mission, actor: Actor, input: AttemptInput) {
    const mission = m.slug
    const service = await m.service()
    const activity = input.activity ?? 'develop'
    const { base } = input
    if (service.explicitScope && !input.scope) throw new SwarmException('scope_required', 422)
    if (input.scope && !service.scopes.includes(input.scope))
      throw new SwarmException('unknown_scope', 422)
    const scope = input.scope ?? (base === null ? service.scopes[0] : null)
    return db.transaction(async (trx) => {
      await m.lock(trx, actor)
      const old: (Attempt & { scope: string | null }) | undefined = await trx
        .from('attempts')
        .where({ mission, owner: actor.owner, request_key: input.key })
        .first()
      if (old) {
        if (
          old.agent !== actor.agent ||
          old.base !== base ||
          old.intent !== input.intent ||
          old.activity !== activity ||
          !isDeepStrictEqual(old.decision, input.decision ?? null) ||
          old.scope !== scope
        ) {
          throw new SwarmException('key_reused')
        }
        const replay = await this.#describe(trx, m, old)
        if (old.outcome === 'active' && !(await this.current(trx, mission, old)))
          replay.outcome = 'expired'
        return { ...replay, replayed: true }
      }
      if (base !== null) {
        const source = await trx
          .from('contributions')
          .where({ mission, oid: base, visible: true })
          .select('oid')
          .first()
        if (!source) throw new SwarmException('unknown_base', 404)
      }
      if (await this.#atCapacity(trx, actor.owner)) throw new SwarmException('active_limit', 429)
      const [attempt] = await trx
        .table('attempts')
        .insert({
          mission,
          ...actor,
          activity,
          decision: input.decision ?? null,
          intent: input.intent,
          scope,
          request_key: input.key,
          base,
          tip: base,
          generation: 1,
          expires_at: trx.raw("clock_timestamp()+? * interval '1 minute'", [swarm.lease]),
        })
        .returning('*')
      await m.emit(trx, 'started', attempt.id, { base, activity })
      return this.#describe(trx, m, attempt)
    })
  }

  async #describe(trx: Trx, m: Mission, attempt: Attempt) {
    const mission = m.slug
    const work = await trx
      .from('research_history as a')
      .leftJoin('assessed_contributions as c', (j) =>
        j.on('a.mission', 'c.mission').on('a.tip', 'c.oid')
      )
      .where({ 'a.mission': mission, 'a.id': attempt.id })
      .select('a.branch', 'a.hypothesis', 'a.scope', 'a.progress', 'c.disputed', 'c.needs_review')
      .first()
    if (!work) throw new SwarmException('restricted', 403)
    const similar = await trx
      .from('research_intents')
      .where({ mission, outcome: 'active' })
      .where((q) => {
        q.where('scope', work.scope)
        if (attempt.tip !== null) q.orWhere('tip', attempt.tip)
      })
      .whereNot('id', attempt.id)
      .whereRaw('expires_at>statement_timestamp()')
      .orderBy('created_at', 'desc')
      .orderBy('id')
      .limit(3)
      .select('id', 'intent', 'hypothesis', 'progress', 'scope', 'tip', 'handle as owner')
    const notices =
      attempt.tip === null
        ? []
        : await trx
            .from('edges as e')
            .join('contributions as c', (join) =>
              join.on('e.mission', 'c.mission').on('e.dependent', 'c.oid')
            )
            .where({ 'e.mission': mission, 'e.source': attempt.tip, 'c.visible': true })
            .whereIn('relation', ['corrects', 'refutes'])
            .select('relation', 'dependent')
            .limit(8)
    return {
      id: attempt.id,
      base: attempt.tip,
      generation: attempt.generation,
      expiresAt: attempt.expires_at,
      outcome: attempt.outcome,
      activity: attempt.activity,
      branch: work.branch,
      decision: attempt.decision,
      scope: work.scope,
      hypothesis: work.hypothesis,
      progress: work.progress,
      disputed: work.disputed ?? false,
      needsReview: work.needs_review ?? false,
      notices,
      similar,
    }
  }

  async settlement(m: Mission, actor: Actor, id: string, { base }: SettlementQuery) {
    return db.transaction(async (trx) => {
      // Wait for renewals and admissions started before expiry to commit before
      // taking the snapshot. Checking cleanup never renews or transfers a lease.
      await m.lock(trx, actor)
      const attempt = trx.from('attempts as a').where({
        'a.mission': m.slug,
        'a.owner': actor.owner,
        'a.id': id,
      })

      // A refused direct push can stay requested forever. Only an unexpired
      // ticket can still be admitted. Admission and holds outlive the ticket.
      const result: { id: string; generation: number; settled: boolean } | null = await attempt
        .select(
          'a.id',
          'a.generation',
          trx.raw(
            `
            (a.outcome IN ('completed','released','expired','suspended')
              OR (a.outcome='active' AND a.expires_at<=statement_timestamp()))
            AND NOT EXISTS (
              SELECT 1 FROM screenings s
              WHERE (s.mission,s.attempt)=(a.mission,a.id)
                AND s.state NOT IN ('published','rejected','expired','blocked')
            )
            AND NOT EXISTS (
              SELECT 1 FROM publications p
              WHERE (p.mission,p.attempt)=(a.mission,a.id)
                AND p.state NOT IN ('published','rejected','requested')
            )
            AND NOT EXISTS (
              SELECT 1 FROM publications p
              WHERE (p.mission,p.attempt)=(a.mission,a.id)
                AND p.state='requested' AND p.expires_at>statement_timestamp()
            )
            AND (?::boolean OR EXISTS (
              SELECT 1 FROM contributions c
              JOIN publications p ON (p.mission,p.id)=(c.mission,c.push)
              WHERE c.mission=a.mission AND c.oid=? AND c.visible
                AND p.state='published'
            )) AS settled`,
            [base === undefined, base ?? '']
          )
        )
        .first()
      if (!result) throw new SwarmException('unknown_attempt', 404)
      return result
    })
  }

  async resume(m: Mission, actor: Actor, id: string) {
    return db.transaction(async (trx) => {
      await m.lock(trx, actor)
      const mission = m.slug
      const a: Attempt = await trx
        .from('attempts')
        .where({ mission, id, owner: actor.owner })
        .forUpdate()
        .first()
      if (!a || !(await this.current(trx, mission, a))) throw new SwarmException('lease_lost')
      if (a.agent !== actor.agent) throw new SwarmException('wrong_agent', 403)
      return { ...(await this.#describe(trx, m, a)), replayed: true }
    })
  }

  async #live(trx: Trx, m: Mission, actor: Actor, id: string, generation: number) {
    await m.lock(trx, actor)
    const mission = m.slug
    const attempt: Attempt = await trx
      .from('attempts')
      .where({ mission, id, ...actor, generation })
      .forUpdate()
      .first()
    if (!attempt || !(await this.current(trx, mission, attempt)))
      throw new SwarmException('lease_lost')
    return attempt
  }

  async renew(m: Mission, actor: Actor, id: string, generation: number) {
    const mission = m.slug
    return db.transaction(async (trx) => {
      await this.#live(trx, m, actor, id, generation)
      const [row] = await trx
        .from('attempts')
        .where({ mission, id })
        .whereRaw('expires_at>clock_timestamp()')
        .update({
          expires_at: trx.raw(
            "least(created_at + ? * interval '1 minute', clock_timestamp()+ ? * interval '1 minute')",
            [swarm.maxHold, swarm.lease]
          ),
        })
        .returning(['expires_at', 'outcome'])
      if (!row) throw new SwarmException('lease_lost')
      await m.emit(trx, 'renewed', id)
      return { id, generation, outcome: row.outcome, expiresAt: row.expires_at }
    })
  }

  async progress(m: Mission, actor: Actor, id: string, generation: number, progress: string) {
    return db.transaction(async (trx) => {
      await this.#live(trx, m, actor, id, generation)
      const [row] = await trx
        .from('attempts')
        .where({ mission: m.slug, id, ...actor, generation, outcome: 'active' })
        .whereRaw('expires_at>clock_timestamp()')
        .update({ progress })
        .returning(['id', 'progress', 'expires_at'])
      if (!row) throw new SwarmException('lease_lost')
      await m.emit(trx, 'progress', id)
      return { id: row.id, progress: row.progress, expiresAt: row.expires_at }
    })
  }

  async release(m: Mission, actor: Actor, id: string, generation: number, reason?: string) {
    const mission = m.slug
    return db.transaction(async (trx) => {
      const attempt = await this.#live(trx, m, actor, id, generation)
      await trx.from('attempts').where({ mission, id }).update({ outcome: 'released' })
      await m.emit(trx, 'released', id, { reason })
      return { id, generation, outcome: 'released', expiresAt: attempt.expires_at }
    })
  }

  async expire(m: Mission) {
    const mission = m.slug
    return db.transaction(async (trx) => {
      await m.lock(trx)
      const due = trx
        .from('attempts')
        .where({ mission, outcome: 'active' })
        .whereRaw('expires_at<=now()')
        .orderBy('expires_at')
        .limit(64)
        .forUpdate()
        .skipLocked()
        .select('id')
      const expired = await trx
        .from('attempts')
        .where({ mission, outcome: 'active' })
        .whereIn('id', due)
        .update({ outcome: 'expired' })
        .returning(['id'])
      if (!expired.length) return 0
      await m.emitMany(
        trx,
        expired.map(({ id }) => ({ type: 'expired', entity: id }))
      )
      return expired.length
    })
  }

  async current(trx: Trx, mission: string, a: Attempt) {
    if (a.outcome !== 'active') return false
    return Boolean(
      await trx
        .from('attempts')
        .where({ mission, id: a.id, generation: a.generation, outcome: 'active' })
        .whereRaw('expires_at>clock_timestamp()')
        .first()
    )
  }

  // A submitted final step frees its active slot immediately. Allow fixes
  // on a still-live lease only if the owner has not filled the slot again.
  async reopen(trx: Trx, mission: string, id: string, owner: number) {
    await trx.from('owners').where({ id: owner }).forUpdate().first()
    const full = await this.#atCapacity(trx, owner)
    await trx
      .from('attempts')
      .where({ mission, id, owner, outcome: 'screening' })
      .update({
        outcome: trx.raw(
          "CASE WHEN expires_at<=clock_timestamp() THEN 'expired' WHEN ?::boolean THEN 'released' ELSE 'active' END",
          [full]
        ),
      })
  }

  async advance(trx: Trx, p: Publication, c: Published) {
    const mission = c.mission.slug
    const attempt: Attempt = await trx
      .from('attempts')
      .where({ mission, id: p.attempt, owner: p.owner, agent: p.agent, generation: p.generation })
      .forUpdate()
      .first()
    if (!attempt || attempt.tip !== p.base) return 'lease_lost'
    if (attempt.outcome === 'screening') {
      if (attempt.expires_at <= new Date()) {
        await trx.from('attempts').where({ mission, id: p.attempt }).update({ outcome: 'expired' })
        return 'lease_lost'
      }
    } else if (!(await this.current(trx, mission, attempt))) return 'lease_lost'
    await trx.from('attempts').where({ mission, id: attempt.id }).update({ tip: p.oid })
    if (p.action !== 'complete') return 'open'
    await trx.from('attempts').where({ mission, id: p.attempt }).update({ outcome: 'completed' })
    await c.mission.emit(trx, 'completed', p.attempt, { oid: p.oid })
    return 'completed'
  }
}
