import db from '@adonisjs/lucid/services/db'
import type Mission from '#models/mission'
import swarm from '#config/swarm'
import SwarmException from '#exceptions/swarm_exception'
import { digest } from '#lib/protocol'
import type { TaskRequest } from '#validators/attempt'
import type { Actor, Attempt, Publication, Published, Trx } from '#types/swarm'

export default class CoordinationService {
  async create(m: Mission, actor: Actor, input: TaskRequest) {
    const mission = m.slug
    const service = await m.service()
    if (!service.scopes.includes(input.scope)) throw new SwarmException('invalid_task', 422)
    return db.transaction(async (trx) => {
      await m.lock(trx, actor)
      const required = [...new Set([input.origin, ...input.inputs])]
      const sources = await trx
        .from('assessed_contributions')
        .where({ mission, visible: true })
        .whereIn('oid', required)
      const origin = sources.find((row) => row.oid === input.origin)
      if (!origin || sources.length !== required.length)
        throw new SwarmException('missing_input', 422)
      if (
        input.rule === 'replicate' &&
        (origin.scope !== input.scope ||
          origin.kind === 'seed' ||
          origin.kind === 'verification' ||
          origin.disputed ||
          origin.needs_review ||
          origin.checker_outcome !== 'passed')
      ) {
        throw new SwarmException('not_replicable', 422)
      }
      const dedupe =
        'proposal:' +
        digest(
          JSON.stringify([
            input.scope,
            input.origin,
            input.rule,
            input.goal.toLowerCase(),
            required.sort(),
          ])
        )
      const previous = await trx.from('tasks').where({ mission, dedupe }).first()
      if (previous) return { id: previous.id }
      const count = await trx
        .from('tasks')
        .where({ mission, owner: actor.owner, status: 'open' })
        .count('* as n')
        .first()
      if (Number(count?.n) >= 8) throw new SwarmException('task_quota', 429)
      const { inputs, slots, ...fields } = input
      const [{ id }] = await trx
        .table('tasks')
        .insert({ mission, owner: actor.owner, dedupe, ...fields })
        .returning('id')
      if (inputs.length)
        await trx
          .table('task_inputs')
          .multiInsert(inputs.map((oid) => ({ mission, task: id, oid })))
      await trx
        .table('task_slots')
        .multiInsert(
          Array.from({ length: slots ?? 1 }, (_, i) => ({ mission, task: id, ordinal: i + 1 }))
        )
      await m.emit(trx, 'task_created', id)
      return { id }
    })
  }

  async followUp(
    c: Published,
    trx: Trx,
    rule: 'replicate' | 'review' | 'repair',
    goal: string,
    dedupe: string,
    origin = c.oid
  ) {
    return this.followUps(c, trx, [{ rule, goal, dedupe, origin }])
  }

  async followUps(
    c: Published,
    trx: Trx,
    proposals: {
      rule: 'replicate' | 'review' | 'repair'
      goal: string
      dedupe: string
      origin: string
    }[]
  ) {
    const mission = c.mission.slug
    const count = await trx
      .from('tasks')
      .where({ mission, status: 'open' })
      .whereNull('owner')
      .count('* as n')
      .first()
    const room = 100 - Number(count?.n)
    if (room <= 0) return
    // An already-open review must not consume the last available place.
    if (proposals.length > room) {
      const existing = await trx
        .from('tasks')
        .where({ mission })
        .whereIn(
          'dedupe',
          proposals.map((proposal) => proposal.dedupe)
        )
        .select('dedupe')
      const known = new Set(existing.map((row) => row.dedupe))
      proposals = proposals.filter((proposal) => !known.has(proposal.dedupe))
    }
    if (!proposals.length) return
    const tasks = await trx
      .table('tasks')
      .multiInsert(
        proposals.slice(0, room).map((proposal) => ({
          ...proposal,
          mission,
          scope: c.record.scope,
          output:
            proposal.rule === 'replicate'
              ? 'verification'
              : proposal.rule === 'review'
                ? 'correction or dispute'
                : 'passing result',
        }))
      )
      .onConflict(['mission', 'dedupe'])
      .ignore()
      .returning('id')
    if (!tasks.length) return
    await trx
      .table('task_slots')
      .multiInsert(tasks.map(({ id }) => ({ mission, task: id, ordinal: 1 })))
    await c.mission.emitMany(
      trx,
      tasks.map(({ id }) => ({ type: 'task_created', entity: id }))
    )
  }

  async start(
    m: Mission,
    actor: Actor,
    input: { key: string; intent: string; base?: string },
    taskId?: string
  ) {
    const mission = m.slug
    return db.transaction(async (trx) => {
      await m.lock(trx, actor)
      const task = taskId
        ? await trx
            .from('tasks')
            .where({ mission, id: taskId })
            .whereNotExists(
              trx.from('mission_suspensions').where({ mission }).whereColumn('owner', 'tasks.owner')
            )
            .forUpdate()
            .first()
        : null
      if (taskId && !task) throw new SwarmException('unknown_task', 404)
      const base = task?.origin ?? input.base
      const old: Attempt | undefined = await trx
        .from('attempts')
        .where({ mission, owner: actor.owner, request_key: input.key })
        .first()
      if (old) {
        if (
          old.agent !== actor.agent ||
          old.task !== (taskId ?? null) ||
          old.base !== base ||
          old.intent !== input.intent
        ) {
          throw new SwarmException('key_reused')
        }
        const replay = await this.#describe(trx, m, old)
        if (old.outcome === 'active' && !(await this.current(trx, mission, old)))
          replay.outcome = 'expired'
        return { ...replay, replayed: true }
      }
      const source = await trx
        .from('assessed_contributions')
        .where({ mission, oid: base, visible: true })
        .first()
      if (!source) throw new SwarmException('unknown_base', 404)
      const active = await trx
        .from('attempts')
        .where({ owner: actor.owner, outcome: 'active' })
        .whereRaw('expires_at > clock_timestamp()')
        .count('* as n')
        .first()
      if (Number(active?.n) >= 5) throw new SwarmException('active_limit', 429)
      let generation = 1
      let slot = null
      if (task) {
        if ((source.disputed || source.needs_review) && task.rule === 'replicate')
          throw new SwarmException('under_review')
        const restricted = await trx
          .from('task_inputs as i')
          .join('contributions as c', (j) => j.on('i.mission', 'c.mission').on('i.oid', 'c.oid'))
          .where({ 'i.mission': mission, 'i.task': task.id, 'c.visible': false })
          .first()
        if (restricted) throw new SwarmException('restricted', 403)
        const holders = await trx
          .from('attempts')
          .where({ mission, task: task.id, owner: actor.owner })
          .whereRaw("(outcome='completed' OR (outcome='active' AND expires_at>clock_timestamp()))")
          .first()
        if (task.rule === 'replicate' && source.owner === actor.owner)
          throw new SwarmException('independent_owner_required', 403)
        if (holders || task.status !== 'open')
          throw new SwarmException('task_unavailable', 409, { alternatives: 'explore' })
        const available = await trx
          .from('task_slots')
          .where({ mission, task: task.id })
          .whereNull('completed_by')
          .whereRaw('(attempt IS NULL OR expires_at<=clock_timestamp())')
          .orderBy('ordinal')
          .forUpdate()
          .first()
        if (!available) throw new SwarmException('task_busy', 409, { alternatives: 'explore' })
        if (available.attempt) {
          await trx
            .from('attempts')
            .where({ mission, id: available.attempt, outcome: 'active' })
            .update({ outcome: 'expired' })
          await m.emit(trx, 'expired', available.attempt, { task: task.id })
        }
        slot = available.ordinal
        generation = available.generation + 1
      }
      const [attempt] = await trx
        .table('attempts')
        .insert({
          mission,
          ...actor,
          intent: input.intent,
          request_key: input.key,
          base,
          tip: base,
          task: taskId ?? null,
          slot,
          generation,
          expires_at: trx.raw("clock_timestamp()+? * interval '1 minute'", [swarm.lease]),
        })
        .returning('*')
      if (task)
        await trx
          .from('task_slots')
          .where({ mission, task: task.id, ordinal: slot })
          .update({ generation, attempt: attempt.id, expires_at: attempt.expires_at })
      await m.emit(trx, task ? 'claimed' : 'started', attempt.id, { base, task: taskId })
      return this.#describe(trx, m, attempt)
    })
  }

  async #describe(trx: Trx, m: Mission, attempt: Attempt) {
    const mission = m.slug
    const similar = await trx
      .from('attempts')
      .where({ mission, tip: attempt.tip, outcome: 'active' })
      .whereNot('id', attempt.id)
      .whereRaw('expires_at>statement_timestamp()')
      .limit(3)
      .select('id', 'intent')
    const notices = await trx
      .from('edges as e')
      .join('contributions as c', (join) =>
        join.on('e.mission', 'c.mission').on('e.dependent', 'c.oid')
      )
      .where({ 'e.mission': mission, 'e.source': attempt.tip, 'c.visible': true })
      .whereIn('relation', ['corrects', 'refutes'])
      .select('relation', 'dependent')
      .limit(8)
    const source = await trx
      .from('assessed_contributions')
      .where({ mission, oid: attempt.tip, visible: true })
      .first()
    if (!source) throw new SwarmException('restricted', 403)
    const task = attempt.task
      ? await trx.from('tasks').where({ mission, id: attempt.task }).first()
      : null
    return {
      id: attempt.id,
      base: attempt.tip,
      generation: attempt.generation,
      expiresAt: attempt.expires_at,
      outcome: attempt.outcome,
      task: attempt.task,
      rule: task?.rule,
      scope: task?.scope ?? source.scope,
      disputed: source.disputed,
      needsReview: source.needs_review,
      notices,
      similar,
    }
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
      if (a.agent !== actor.agent) {
        const browser = await trx
          .from('agents')
          .where({ owner: actor.owner, name: 'browser', id: a.agent })
          .first()
        if (!browser) throw new SwarmException('wrong_agent', 403)
        await trx
          .from('attempts')
          .where({ mission, id, agent: a.agent })
          .update({ agent: actor.agent })
      }
      return { ...(await this.#describe(trx, m, a)), replayed: a.agent === actor.agent }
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
      const attempt = await this.#live(trx, m, actor, id, generation)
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
      if (attempt.task)
        await trx
          .from('task_slots')
          .where({ mission, task: attempt.task, ordinal: attempt.slot, attempt: id, generation })
          .update({ expires_at: row.expires_at })
      await m.emit(trx, 'renewed', id, { task: attempt.task })
      return { id, generation, outcome: row.outcome, expiresAt: row.expires_at }
    })
  }

  async release(m: Mission, actor: Actor, id: string, generation: number) {
    const mission = m.slug
    return db.transaction(async (trx) => {
      const attempt = await this.#live(trx, m, actor, id, generation)
      await trx.from('attempts').where({ mission, id }).update({ outcome: 'released' })
      if (attempt.task)
        await trx
          .from('task_slots')
          .where({ mission, task: attempt.task, ordinal: attempt.slot, attempt: id, generation })
          .update({ attempt: null, expires_at: null })
      await m.emit(trx, 'released', id, { task: attempt.task })
      return { id, generation, outcome: 'released', expiresAt: attempt.expires_at }
    })
  }

  // Claims reclaim expired slots immediately. This sweep updates the public
  // cursor even when nobody has tried to claim a free slot yet.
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
        .returning(['id', 'task'])
      if (!expired.length) return 0
      await trx
        .from('task_slots')
        .where({ mission })
        .whereNull('completed_by')
        .whereIn(
          'attempt',
          expired.map(({ id }) => id)
        )
        .update({ attempt: null, expires_at: null })
      await m.emitMany(
        trx,
        expired.map(({ id, task }) => ({ type: 'expired', entity: id, data: { task } }))
      )
      return expired.length
    })
  }

  async current(trx: Trx, mission: string, a: Attempt) {
    if (a.outcome !== 'active') return false
    if (
      a.task &&
      !(await trx
        .from('task_slots')
        .where({ mission, task: a.task, ordinal: a.slot, attempt: a.id, generation: a.generation })
        .whereNull('completed_by')
        .whereRaw('expires_at>clock_timestamp()')
        .forUpdate()
        .first())
    )
      return false
    return Boolean(
      await trx
        .from('attempts')
        .where({ mission, id: a.id, generation: a.generation, outcome: 'active' })
        .whereRaw('expires_at>clock_timestamp()')
        .first()
    )
  }

  async advance(trx: Trx, p: Publication, c: Published) {
    const mission = c.mission.slug
    const attempt: Attempt = await trx
      .from('attempts')
      .where({ mission, id: p.attempt, owner: p.owner, agent: p.agent, generation: p.generation })
      .forUpdate()
      .first()
    if (!attempt || !(await this.current(trx, mission, attempt))) return 'lease_lost'
    await trx.from('attempts').where({ mission, id: attempt.id }).update({ tip: p.oid })
    if (p.action !== 'complete') return 'open'
    if (attempt.task) {
      const task = await trx.from('tasks').where({ mission, id: attempt.task }).forUpdate().first()
      const inputs = await trx.from('task_inputs').where({ mission, task: task.id }).select('oid')
      const r = c.record
      const cites = (relation: string) =>
        r.links.some((l) => l.target === task.origin && l.relation === relation)
      const accepted =
        task.rule === 'replicate'
          ? r.kind === 'verification' && cites('verifies') && c.verdict.outcome === 'passed'
          : task.rule === 'review'
            ? cites('corrects') || cites('refutes')
            : task.rule === 'evidence'
              ? c.verdict.outcome !== 'unscored'
              : ['result', 'correction'].includes(r.kind) && c.verdict.outcome === 'passed'
      if (
        !accepted ||
        task.scope !== r.scope ||
        task.status !== 'open' ||
        inputs.some((i) => i.oid !== task.origin && !r.links.some((l) => l.target === i.oid))
      )
        return 'not_accepted'
      const won = await trx
        .from('task_slots')
        .where({ mission, task: task.id, attempt: attempt.id, generation: p.generation })
        .whereRaw('expires_at>clock_timestamp()')
        .whereNull('completed_by')
        .update({ completed_by: p.owner })
      if (!won) return 'lease_lost'
      const remaining = await trx
        .from('task_slots')
        .where({ mission, task: task.id })
        .whereNull('completed_by')
        .first()
      if (!remaining)
        await trx.from('tasks').where({ mission, id: task.id }).update({ status: 'done' })
    }
    await trx.from('attempts').where({ mission, id: p.attempt }).update({ outcome: 'completed' })
    await c.mission.emit(trx, 'completed', p.attempt, { task: attempt.task, oid: p.oid })
    return 'completed'
  }
}
