import db from '@adonisjs/lucid/services/db'
import string from '@adonisjs/core/helpers/string'
import SwarmException from '#exceptions/swarm_exception'
import { tasks, editorialInstructions } from '../values/editorial.js'
import config from '#config/editor'
import type Mission from '#models/mission'
import { digest } from '#lib/protocol'
import type { Actor, ReviewSelection, Trx } from '#types/swarm'
import type {
  EditorialBrief,
  EditorialTask,
  EditorialPass,
  EditorialSnapshot,
  StoredEdition,
  Highlight,
} from '#types/editor'
import { taskSlots, editionValidator, type Edition } from '#validators/edition'

const promptVersion = 6
const updates = ['published', 'disputed', 'policy_changed', 'restored', 'conflict']

export default class EditorialService {
  // Check cited sources and adjacent records whose links may now be private.
  // Restoring access never silently republishes previously withdrawn prose.
  static async withdrawChanged(
    m: Mission,
    trx: Trx,
    brief: EditorialBrief,
    affected: ReviewSelection
  ) {
    if (!(await trx.from('editor_sources').where({ mission: m.slug }).select('oid').first())) return
    // Look up citations by (mission, oid). A combined OR with a dependent
    // subquery can scan the entire editorial archive on each publication.
    const { rowCount } = await trx.rawQuery(
      `WITH changed AS MATERIALIZED (?), affected AS (
        SELECT oid FROM changed
        UNION
        SELECT dependent FROM edges WHERE mission=? AND source IN (SELECT oid FROM changed)
      ), candidates AS (
        SELECT s.* FROM affected a JOIN editor_sources s ON s.oid=a.oid WHERE s.mission=?
        UNION ALL
        SELECT s.* FROM editor_sources s WHERE s.mission=? AND ?::boolean
      ), touched AS MATERIALIZED (
        SELECT s.* FROM candidates s JOIN editor_blocks b USING (mission,edition,position)
        WHERE b.withdrawn_at IS NULL
      ), stale AS (
        SELECT s.mission,s.edition,s.position FROM touched s
        LEFT JOIN ?? v ON (s.mission,s.oid)=(v.mission,v.oid)
        WHERE s.state IS DISTINCT FROM v.state
      )
      UPDATE editor_blocks b SET withdrawn_at=clock_timestamp()
      FROM stale s WHERE (s.mission,s.edition)=(b.mission,b.edition)
        -- Position zero holds the evidence for the headline and all daily items.
        AND (s.position=b.position OR (s.position=0 AND b.kind='item'))
        AND b.withdrawn_at IS NULL`,
      [
        affected?.query ?? trx.knexRawQuery('SELECT NULL::text AS oid WHERE false'),
        m.slug,
        m.slug,
        m.slug,
        affected === null,
        brief.eligibility,
      ]
    )
    if (rowCount) await m.advanceEdition(trx)
  }

  // The server privately binds the daily news to the supplied reports.
  // Never send the editor’s input references to the public page.
  async editions(
    m: Mission,
    trx: Trx,
    brief: EditorialBrief,
    {
      offset = 0,
      limit = 1,
      selected,
      headlineOnly = false,
    }: {
      offset?: number
      limit?: number
      selected?: string
      headlineOnly?: boolean
    } = {}
  ) {
    const { rows }: { rows: StoredEdition[] } = await trx.rawQuery(
      `
      WITH page AS (
        SELECT e.id,e.mission,e.revision,e.published_at,h.body AS headline FROM editor_editions e
        JOIN editor_runs r USING (mission,id)
        JOIN editor_blocks h ON (h.mission,h.edition)=(e.mission,e.id)
          AND h.kind='headline' AND h.withdrawn_at IS NULL
        WHERE e.mission=? AND e.seed=? AND e.version=? AND r.prompt_version BETWEEN 4 AND ?
          AND (?='' OR e.id=nullif(?,'')::uuid)
        ORDER BY e.revision DESC LIMIT ? OFFSET ?
      )
      SELECT p.id,p.published_at,p.headline,
        CASE WHEN ? THEN '[]'::json ELSE (
          SELECT json_agg(json_build_object('title',b.headline,'description',b.body) ORDER BY b.position)
          FROM editor_blocks b WHERE (b.mission,b.edition)=(p.mission,p.id) AND b.kind='item'
        ) END AS items,
        json_agg(json_build_object('oid',s.oid,'fingerprint',s.fingerprint)) AS sources
      FROM page p JOIN editor_sources s ON (s.mission,s.edition)=(p.mission,p.id) AND s.position=0
      GROUP BY p.mission,p.id,p.published_at,p.revision,p.headline
      ORDER BY p.revision DESC
    `,
      [
        m.slug,
        m.seed,
        m.version,
        promptVersion,
        selected ?? '',
        selected ?? '',
        limit,
        offset,
        headlineOnly,
      ]
    )
    const ids = [...new Set(rows.flatMap((r) => r.sources.map((s) => s.oid)))]
    const eligible = await brief.facts(m.slug, ids, trx)
    const facts = new Map(eligible.map((f) => [f.oid, f.fingerprint]))
    return rows
      .filter((row) => row.sources.every((s) => facts.get(s.oid) === s.fingerprint))
      .map(({ id, headline, items, published_at: publishedAt }) => ({
        id,
        headline,
        items,
        published: publishedAt.toISOString(),
      }))
  }

  // Every slot is bound to its own evidence. Replacing or retiring a card
  // withdraws its predecessor permanently, even if the new sources disappear.
  async highlights(m: Mission, trx: Trx, brief: EditorialBrief): Promise<Highlight[]> {
    const { rows }: { rows: (Omit<Highlight, 'sources'> & Pick<StoredEdition, 'sources'>)[] } =
      await trx.rawQuery(
        `
        SELECT b.story AS slot,b.drawing,b.headline AS title,b.body AS description,
          json_agg(json_build_object('oid',s.oid,'fingerprint',s.fingerprint) ORDER BY s.ordinal) AS sources
        FROM editor_blocks b JOIN editor_editions e ON (e.mission,e.id)=(b.mission,b.edition)
        JOIN editor_runs r ON (r.mission,r.id)=(e.mission,e.id)
        JOIN editor_sources s ON (s.mission,s.edition,s.position)=(b.mission,b.edition,b.position)
        WHERE b.mission=? AND e.seed=? AND e.version=? AND r.prompt_version=?
          AND b.kind='highlight' AND b.withdrawn_at IS NULL
        GROUP BY b.mission,b.edition,b.position ORDER BY b.story
      `,
        [m.slug, m.seed, m.version, promptVersion]
      )
    if (!rows.length) return []
    const ids = [...new Set(rows.flatMap((r) => r.sources.map((s) => s.oid)))]
    const facts = await brief.facts(m.slug, ids, trx)
    const eligible = new Map(facts.map((f) => [f.oid, f]))
    return rows.flatMap(({ sources, ...card }) => {
      const verified = sources.flatMap(({ oid, fingerprint }) => {
        const fact = eligible.get(oid)
        return fact?.fingerprint === fingerprint ? [fact] : []
      })
      return verified.length === sources.length ? [{ ...card, sources: verified }] : []
    })
  }

  // Only reservations advance the schedule. Polling is read-only.
  async tasks(m: Mission, actor: Actor) {
    const { rows } = await db.rawQuery(
      `
      SELECT t.task, s.due_at, s.expires_at,
        CASE WHEN r.agent=? THEN r.id END AS reservation,
        CASE WHEN s.expires_at>clock_timestamp() THEN 'reserved'
          WHEN s.due_at>clock_timestamp() THEN 'scheduled'
          WHEN EXISTS (SELECT 1 FROM mission_events e WHERE e.mission=?
            AND e.seq>coalesce(s.processed,0) AND e.type=ANY(?::text[])) THEN 'available'
          ELSE 'idle' END AS status
      FROM unnest(?::text[]) t(task)
      LEFT JOIN editor_state s ON s.task=t.task AND s.mission=? AND s.seed=? AND s.version=?
      LEFT JOIN editor_runs r ON r.mission=s.mission AND r.id=s.lease
    `,
      [actor.agent, m.slug, updates, tasks, m.slug, m.seed, m.version]
    )
    return rows.map(
      (row: {
        task: EditorialTask
        status: string
        due_at: Date
        expires_at: Date
        reservation: string | null
      }) => ({
        task: row.task,
        status: row.status,
        ...(row.status === 'scheduled' && { dueAt: row.due_at }),
        ...(row.status === 'reserved' && {
          expiresAt: row.expires_at,
          ...(row.reservation && { reservation: row.reservation }),
        }),
      })
    )
  }

  async #claim(m: Mission, actor: Actor, task: EditorialTask): Promise<EditorialPass> {
    const mission = m.slug
    return db.transaction(async (trx) => {
      const active = await m.lock(trx, actor)
      const identity = { mission, task, seed: m.seed, version: m.version }
      const state = await trx
        .from('editor_state')
        .where({ mission, task })
        .select(
          '*',
          trx.raw(
            'due_at<=clock_timestamp() AND (lease IS NULL OR expires_at<=clock_timestamp()) AS available'
          )
        )
        .forUpdate()
        .first()
      const current = state?.seed === m.seed && state?.version === m.version
      if (current && !state.available) throw new SwarmException('task_unavailable')
      const processed = current ? state.processed : 0
      const first = await trx
        .from('mission_events')
        .where({ mission })
        .where('seq', '>', processed)
        .whereIn('type', updates)
        .orderBy('seq')
        .first()
      if (!first) throw new SwarmException('task_unavailable')
      if (state?.lease) await this.#close(trx, mission, state.lease, 'expired')
      const id = string.uuid()
      const through = String(active.next_seq)
      await trx.table('editor_runs').insert({
        ...identity,
        id,
        agent: actor.agent,
        prompt_version: promptVersion,
        first_seq: first.seq,
        last_seq: through,
        outcome: 'reserved',
      })
      const [lease] = await trx
        .table('editor_state')
        .insert({
          ...identity,
          processed,
          lease: id,
          expires_at: trx.raw("clock_timestamp()+interval '15 minutes'"),
        })
        .onConflict(['mission', 'task'])
        .merge()
        .returning('expires_at')
      return { id, task, first: String(first.seq), through, expiresAt: lease.expires_at }
    })
  }

  async #owned(m: Mission, actor: Actor, id: string, trx: Trx) {
    await m.lock(trx, actor)
    const run = await trx
      .from('editor_runs as r')
      .join('editor_state as s', function () {
        this.on('s.mission', 'r.mission').andOn('s.lease', 'r.id').andOn('s.task', 'r.task')
      })
      .where({
        'r.mission': m.slug,
        'r.id': id,
        'r.agent': actor.agent,
        'r.seed': m.seed,
        'r.version': m.version,
        'r.outcome': 'reserved',
      })
      .whereRaw('s.expires_at>clock_timestamp()')
      .select('r.task', 'r.last_seq', 'r.snapshot')
      .forUpdate()
      .first()
    if (!run) throw new SwarmException('reservation_unavailable')
    return {
      task: run.task as EditorialTask,
      through: String(run.last_seq),
      ready: Boolean(run.snapshot),
    }
  }

  async #close(
    trx: Trx,
    mission: string,
    id: string,
    outcome: 'expired' | 'released' | 'stale' | 'published' | 'skipped',
    through?: string
  ) {
    await trx.from('editor_inputs').where({ mission, reservation: id }).delete()
    await trx
      .from('editor_runs')
      .where({ mission, id })
      .update({ outcome, finished_at: trx.raw('clock_timestamp()') })
    const lease = trx.from('editor_state').where({ mission, lease: id })
    if (outcome !== 'expired') lease.whereRaw('expires_at>clock_timestamp()')
    const advanced = await lease
      .update({
        lease: null,
        expires_at: null,
        ...(through && {
          processed: through,
          due_at: trx.raw("clock_timestamp()+interval '24 hours'"),
        }),
      })
      .returning('mission')
    if (!advanced.length) throw new SwarmException('reservation_unavailable')
  }

  async release(m: Mission, actor: Actor, id: string) {
    await db.transaction(async (trx) => {
      await this.#owned(m, actor, id, trx)
      await this.#close(trx, m.slug, id, 'released')
    })
  }

  async reserve(m: Mission, actor: Actor, task: EditorialTask) {
    const { editorial: brief } = await m.service()
    if (!brief) throw new SwarmException('editor_unavailable', 403)
    const pass = await this.#claim(m, actor, task)
    const mission = m.slug
    try {
      // Read the graph without holding a mission lock. Check visibility again
      // before handing any report to the agent.
      const snapshot = await this.#snapshot(m, pass, brief)
      if (Buffer.byteLength(snapshot.prompt) > config.maxBytes)
        throw new SwarmException('editor_input_too_large', 503)
      await db.transaction(async (trx) => {
        await this.#owned(m, actor, pass.id, trx)
        if (
          await trx
            .from('mission_events')
            .where({ mission })
            .where('seq', '>', pass.through)
            .whereIn('type', updates)
            .first()
        )
          throw new SwarmException('research_changed')
        if (!snapshot.facts.length)
          return this.#close(trx, mission, pass.id, 'skipped', pass.through)
        await trx.table('editor_inputs').multiInsert(
          snapshot.facts.map(({ oid, fingerprint }, ordinal) => ({
            mission,
            reservation: pass.id,
            ordinal,
            oid,
            fingerprint,
          }))
        )
        await trx
          .from('editor_runs')
          .where({ mission, id: pass.id })
          .update({ snapshot: digest(snapshot.prompt) })
      })
      if (!snapshot.facts.length) return
      const allowed = taskSlots[task]
      return {
        id: pass.id,
        task,
        expiresAt: pass.expiresAt,
        instructions: [
          editorialInstructions.common,
          brief.instructions,
          editorialInstructions[task],
          task === 'update' ? '' : editorialInstructions.cards + '\n' + brief.diagramExamples,
        ].join('\n'),
        slots: allowed,
        schema: editionValidator.responseSchema(allowed),
        input: JSON.parse(snapshot.prompt),
      }
    } catch (error) {
      // If the database is unavailable the bounded lease still expires.
      await this.release(m, actor, pass.id).catch(() => {})
      throw error
    }
  }

  async #snapshot(
    m: Mission,
    pass: EditorialPass,
    brief: EditorialBrief
  ): Promise<EditorialSnapshot> {
    const mission = m.slug
    const empty = { prompt: '', facts: [] }
    return db.transaction(
      async (trx) => {
        // Cover the complete interval. Round-robin across objectives and
        // report kinds so a burst of one kind cannot fill the whole prompt.
        const { rows } = await trx.rawQuery(
          `
          SELECT oid FROM (
            SELECT c.oid,c.created_at,row_number() OVER (
              PARTITION BY c.scope,c.kind ORDER BY c.created_at DESC,c.oid
            ) AS rank
            FROM ?? c JOIN mission_events e ON e.mission=c.mission AND e.entity=c.oid
            WHERE c.mission=? AND e.type='published' AND e.seq BETWEEN ? AND ?
              AND c.kind<>'hypothesis' AND NOT EXISTS (
                SELECT 1 FROM ?? p WHERE p.mission=c.mission AND p.content_key=c.content_key
                  AND (p.created_at,p.oid)<(c.created_at,c.oid)
              )
          ) candidates ORDER BY rank,created_at DESC,oid LIMIT ?
        `,
          [
            brief.eligibility,
            mission,
            pass.first,
            pass.through,
            brief.eligibility,
            config.sampleSize,
          ]
        )
        const changed = rows.map((r: { oid: string }) => r.oid)
        const facts = await brief.facts(mission, changed, trx)
        if (!facts.length) return empty
        const fresh = new Set(facts.map((f) => f.oid))
        const related = await trx
          .from('edges')
          .where({ mission })
          .whereIn('dependent', [...fresh])
          .whereNotIn('source', [...fresh])
          .whereNot('relation', 'base')
          .distinct('source')
          .orderBy('source')
          .limit(8)
        facts.push(
          ...(await brief.facts(
            mission,
            related.map((l) => l.source),
            trx
          ))
        )
        const dailyCount = facts.length
        const existing = pass.task === 'update' ? [] : await this.highlights(m, trx, brief)
        const included = new Set(facts.map((f) => f.oid))
        for (const card of existing) {
          for (const fact of card.sources) {
            if (!included.has(fact.oid)) facts.push(fact)
            included.add(fact.oid)
          }
        }
        const ids = new Map(facts.map((fact, i) => [fact.oid, 'S' + (i + 1)]))
        const relations = await trx
          .from('edges')
          .where({ mission })
          .whereIn('dependent', [...ids.keys()])
          .whereIn('source', [...ids.keys()])
          .whereNot('relation', 'base')
          .orderBy(['dependent', 'source', 'relation'])
          .select('source', 'dependent', 'relation')
        const context = await brief.context(mission, trx)
        if (existing.length)
          context.highlights = existing.map(({ slot, title, description, sources }) => ({
            slot,
            title,
            description,
            sources: sources.map((f) => ids.get(f.oid)),
          }))
        const reports = facts.map(
          ({ oid, scope, kind, summary, status, measurement, details }, i) => ({
            id: 'S' + (i + 1),
            fresh: fresh.has(oid),
            scope,
            kind,
            summary,
            status,
            measurement,
            details,
            links: relations
              .filter((r) => r.dependent === oid)
              .map((r) => ({ relation: r.relation, target: ids.get(r.source) })),
          })
        )
        let prompt = JSON.stringify({ context, facts: reports })
        if (Buffer.byteLength(prompt) > config.maxBytes) {
          const compact = reports.map(({ details, ...report }) => ({
            ...report,
            details: { outcome: details.outcome, disagrees: details.disagrees },
          }))
          prompt = JSON.stringify({ context, facts: compact })
          // Long-lived cards must not crowd the new reports out of the daily review.
          if (existing.length && Buffer.byteLength(prompt) > config.maxBytes) {
            context.highlights = existing.map(({ slot, title }) => ({ slot, title }))
            facts.length = dailyCount
            const sample = compact.slice(0, dailyCount)
            const visible = new Set(sample.map((r) => r.id))
            for (const report of sample)
              report.links = report.links.filter((link) => link.target && visible.has(link.target))
            prompt = JSON.stringify({ context, facts: sample })
          }
        }
        return { facts, prompt }
      },
      { isolationLevel: 'repeatable read' }
    )
  }

  async submit(m: Mission, actor: Actor, id: string, edition: Edition) {
    const mission = m.slug
    const { editorial } = await m.service()
    if (!editorial) throw new SwarmException('editor_unavailable', 403)
    const result = await db.transaction(async (trx) => {
      const pass = await this.#owned(m, actor, id, trx)
      if (!pass.ready) throw new SwarmException('reservation_unavailable')
      const changes = [...edition.retire, ...edition.highlights.map((h) => h.slot)]
      if (
        (pass.task !== 'update' && edition.headline) ||
        changes.some((slot) => !taskSlots[pass.task].includes(slot))
      )
        throw new SwarmException('wrong_editor_task', 422)

      // Restore S1..Sn from the reservation, never from client-provided IDs.
      // Unrelated new reports wait for the next review. Corrections and hidden
      // inputs invalidate this draft and make the range available again.
      const inputs = await trx
        .from('editor_inputs')
        .where({ mission, reservation: id })
        .orderBy('ordinal')
      const current = await editorial.facts(
        mission,
        inputs.map((r) => r.oid),
        trx
      )
      const byId = new Map(current.map((f) => [f.oid, f]))
      const facts = inputs.flatMap((r) => {
        const fact = byId.get(r.oid)
        return fact && fact.fingerprint === r.fingerprint ? [fact] : []
      })
      if (
        !inputs.length ||
        facts.length !== inputs.length ||
        (await trx
          .from('mission_events')
          .where({ mission })
          .where('seq', '>', pass.through)
          .whereIn(
            'type',
            updates.filter((type) => type !== 'published')
          )
          .first())
      ) {
        await this.#close(trx, mission, id, 'stale')
        return null
      }
      const existing = changes.length ? await this.highlights(m, trx, editorial) : []
      const titles = new Set(
        existing.filter((h) => !changes.includes(h.slot)).map((h) => h.title.toLowerCase())
      )
      if (edition.retire.some((slot) => !existing.some((h) => h.slot === slot)))
        throw new SwarmException('unknown_highlight', 422)
      const highlights = edition.highlights.map(({ sources, ...card }, i) => {
        if (titles.has(card.title.toLowerCase()))
          throw new SwarmException('duplicate_highlight', 422)
        titles.add(card.title.toLowerCase())
        const evidence = sources.map((alias) => {
          const fact = facts[Number(alias.slice(1)) - 1]
          if (!fact) throw new SwarmException('unknown_research_source', 422)
          return fact
        })
        if (card.slot.startsWith('method') && evidence.every((f) => f.kind === 'hypothesis'))
          throw new SwarmException('untested_method', 422)
        editorial.check(card.title + ' ' + card.description, evidence)
        return { ...card, position: edition.items.length + 1 + i, evidence }
      })
      const publish = Boolean(edition.headline || changes.length)
      if (edition.headline) {
        editorial.check(edition.headline, [])
        editorial.check(
          edition.items.map((item) => item.title + ' ' + item.description).join(' '),
          facts
        )
      }
      if (publish) {
        const revision = await m.advanceEdition(trx)
        await trx.table('editor_editions').insert({
          mission,
          id,
          task: pass.task,
          seed: m.seed,
          version: m.version,
          revision,
          through: pass.through,
        })
        if (changes.length) {
          await trx
            .from('editor_blocks')
            .where({ mission, kind: 'highlight' })
            .whereIn('story', changes)
            .whereNull('withdrawn_at')
            .update({ withdrawn_at: trx.raw('clock_timestamp()') })
        }
        if (edition.headline) {
          await trx.table('editor_blocks').multiInsert([
            {
              mission,
              edition: id,
              position: 0,
              kind: 'headline',
              headline: null,
              body: edition.headline,
            },
            ...edition.items.map(({ title, description }, i) => ({
              mission,
              edition: id,
              position: i + 1,
              kind: 'item',
              headline: title,
              body: description,
            })),
          ])
          await trx.table('editor_sources').multiInsert(
            facts.map(({ oid, fingerprint, state }, ordinal) => ({
              state,
              ordinal,
              mission,
              edition: id,
              position: 0,
              oid,
              fingerprint,
            }))
          )
        }
        if (highlights.length) {
          await trx.table('editor_blocks').multiInsert(
            highlights.map((h) => ({
              mission,
              edition: id,
              position: h.position,
              kind: 'highlight',
              story: h.slot,
              drawing: h.drawing,
              headline: h.title,
              body: h.description,
            }))
          )
          await trx.table('editor_sources').multiInsert(
            highlights.flatMap((h) =>
              h.evidence.map(({ oid, fingerprint, state }, ordinal) => ({
                mission,
                edition: id,
                position: h.position,
                ordinal,
                oid,
                fingerprint,
                state,
              }))
            )
          )
        }
        m.notifyProgress(trx)
      }
      const outcome = publish ? 'published' : 'skipped'
      await this.#close(trx, mission, id, outcome, pass.through)
      return { id, task: pass.task, outcome }
    })
    if (!result) throw new SwarmException('research_changed')
    return result
  }
}
