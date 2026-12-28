import db from '@adonisjs/lucid/services/db'
import string from '@adonisjs/core/helpers/string'
import SwarmException from '#exceptions/swarm_exception'
import { tasks } from '../values/editorial.js'
import config from '#config/editor'
import type Mission from '#models/mission'
import { digest } from '#lib/protocol'
import type { Actor, ReviewSelection, Trx } from '#types/swarm'
import type {
  EditorialBrief,
  EditorialTask,
  EditorialPass,
  StoredEdition,
  Highlight,
} from '#types/editor'
import { taskSlots, editionValidator, type Edition } from '#validators/edition'
import type { ResearchQuery } from '#validators/editorial_research'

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
      featuredOnly = false,
    }: {
      offset?: number
      limit?: number
      selected?: string
      featuredOnly?: boolean
    } = {}
  ) {
    const { rows }: { rows: StoredEdition[] } = await trx.rawQuery(
      `
      WITH page AS (
        SELECT e.id,e.mission,e.revision,e.published_at,h.headline AS title,h.body AS subtitle,h.drawing FROM editor_editions e
        JOIN editor_runs r USING (mission,id)
        JOIN editor_blocks h ON (h.mission,h.edition)=(e.mission,e.id)
          AND h.kind='headline' AND h.withdrawn_at IS NULL
        WHERE e.mission=? AND e.version=? AND r.prompt_version=?
          AND (?='' OR e.id=nullif(?,'')::uuid)
        ORDER BY e.revision DESC LIMIT ? OFFSET ?
      )
      SELECT p.id,p.published_at,p.title,p.subtitle,p.drawing,
        json_agg(json_build_object('oid',s.oid,'fingerprint',s.fingerprint)) AS sources
      FROM page p JOIN editor_sources s ON (s.mission,s.edition)=(p.mission,p.id) AND s.position=0
      GROUP BY p.mission,p.id,p.published_at,p.revision,p.title,p.subtitle,p.drawing
      ORDER BY p.revision DESC
    `,
      [
        m.slug,
        m.version,
        brief.prompt.version.journal,
        selected ?? '',
        selected ?? '',
        limit,
        offset,
      ]
    )
    const ids = [...new Set(rows.flatMap((r) => r.sources.map((s) => s.oid)))]
    const eligible = await brief.facts(m.slug, ids, trx)
    const facts = new Map(eligible.map((f) => [f.oid, f.fingerprint]))
    const visible = rows.filter((row) =>
      row.sources.every((s) => facts.get(s.oid) === s.fingerprint)
    )
    if (!visible.length) return []
    // On the homepage only the newest visible article can be expanded.
    const articles = featuredOnly ? visible.slice(0, 1) : visible
    const items = await trx
      .from('editor_blocks')
      .where({ mission: m.slug, kind: 'item' })
      .whereIn(
        'edition',
        articles.map((row) => row.id)
      )
      .whereNull('withdrawn_at')
      .orderBy('position')
      .select('edition', 'headline as title', 'body as description')
    const sections = Map.groupBy(items, (item) => item.edition)
    return visible.map(({ id, title, subtitle, drawing, published_at: publishedAt }) => ({
      id,
      title,
      subtitle,
      drawing,
      items: (sections.get(id) ?? []).map((item) => ({
        title: item.title as string,
        description: item.description as string,
      })),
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
        WHERE b.mission=? AND e.version=? AND r.prompt_version=?
          AND b.kind='highlight' AND b.withdrawn_at IS NULL
        GROUP BY b.mission,b.edition,b.position ORDER BY b.story
      `,
        [m.slug, m.version, brief.prompt.version.highlights]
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
      LEFT JOIN editor_state s ON s.task=t.task AND s.mission=? AND s.version=?
      LEFT JOIN editor_runs r ON r.mission=s.mission AND r.id=s.lease
    `,
      [actor.agent, m.slug, updates, tasks, m.slug, m.version]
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

  async #claim(
    m: Mission,
    actor: Actor,
    task: EditorialTask,
    promptVersion: number
  ): Promise<EditorialPass> {
    const mission = m.slug
    return db.transaction(async (trx) => {
      const active = await m.lock(trx, actor)
      const identity = { mission, task, version: m.version }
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
      const current = state?.version === m.version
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

  async #owned(
    m: Mission,
    actor: Actor,
    id: string,
    trx: Trx,
    brief?: EditorialBrief,
    readOnly = false
  ) {
    if (!readOnly) await m.lock(trx, actor)
    const query = trx
      .from('editor_runs as r')
      .join('editor_state as s', function () {
        this.on('s.mission', 'r.mission').andOn('s.lease', 'r.id').andOn('s.task', 'r.task')
      })
      .where({
        'r.mission': m.slug,
        'r.id': id,
        'r.agent': actor.agent,
        'r.version': m.version,
        'r.outcome': 'reserved',
      })
      .whereRaw('s.expires_at>clock_timestamp()')
      .select('r.task', 'r.prompt_version', 'r.first_seq', 'r.last_seq', 'r.snapshot')
    if (!readOnly) query.forUpdate()
    const run = await query.first()
    // An obsolete lease can be released, but cannot supply an old draft or skip the reading step.
    if (!run || (brief && run.prompt_version !== brief.prompt.version[run.task as EditorialTask]))
      throw new SwarmException('reservation_unavailable')
    return {
      task: run.task as EditorialTask,
      first: String(run.first_seq),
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
    const pass = await this.#claim(m, actor, task, brief.prompt.version[task])
    const mission = m.slug
    try {
      // Read the graph without holding a mission lock. Check visibility again
      // before handing any report to the agent.
      const input = await this.#brief(m, pass, brief)
      const prompt = JSON.stringify(input)
      if (Buffer.byteLength(prompt) > config.maxBytes)
        throw new SwarmException('editor_input_too_large', 503)
      await db.transaction(async (trx) => {
        await this.#owned(m, actor, pass.id, trx, brief)
        if (
          await trx
            .from('mission_events')
            .where({ mission })
            .where('seq', '>', pass.through)
            .whereIn('type', updates)
            .first()
        )
          throw new SwarmException('research_changed')
        await trx
          .from('editor_runs')
          .where({ mission, id: pass.id })
          .update({ snapshot: digest(prompt) })
      })
      const allowed = taskSlots[task]
      return {
        id: pass.id,
        task,
        expiresAt: pass.expiresAt,
        instructions: brief.prompt.instructions[task],
        slots: allowed,
        schema: editionValidator.responseSchema(allowed),
        input,
      }
    } catch (error) {
      // If the database is unavailable the bounded lease still expires.
      await this.release(m, actor, pass.id).catch(() => {})
      throw error
    }
  }

  async #brief(m: Mission, pass: EditorialPass, brief: EditorialBrief) {
    return db.transaction(
      async (trx) => {
        const events = trx
          .from('mission_events')
          .where({ mission: m.slug })
          .whereBetween('seq', [pass.first, pass.through])
        const range = await events
          .clone()
          .select(trx.raw('min(created_at) AS start,max(created_at) AS finish'))
          .firstOrFail()
        const counts = await events
          .whereIn('type', updates)
          .groupBy('type')
          .select('type')
          .count('* as count')
        const context = await brief.context(m.slug, trx)
        if (pass.task === 'highlights') {
          const cards = await this.highlights(m, trx, brief)
          context.highlights = cards.map(({ slot, title, description, sources }) => ({
            slot,
            title,
            description,
            sources: sources.map((f) => f.oid),
          }))
        }
        return {
          from: range.start.toISOString(),
          until: range.finish.toISOString(),
          changes: counts,
          context,
        }
      },
      { isolationLevel: 'repeatable read' }
    )
  }

  #publishedEvents(trx: Trx, mission: string, through: string) {
    return trx
      .from('mission_events as e')
      .where({ 'e.mission': mission, 'e.type': 'published' })
      .where('e.seq', '<=', through)
  }

  // The same author's identical submission must not become news twice.
  // Independent repetitions have their own content keys.
  #publications(trx: Trx, mission: string, brief: EditorialBrief, through: string) {
    // Check one publication at a time as we walk the event index. Joining two
    // copies of the full eligibility view can multiply the work on a small page.
    return this.#publishedEvents(trx, mission, through)
      .joinRaw(
        `JOIN LATERAL (
          SELECT mission,oid,category,kind,scope,content_key,created_at FROM ??
          WHERE mission=e.mission AND oid=e.entity LIMIT 1
        ) r ON true`,
        [brief.eligibility]
      )
      .whereRaw(
        `(SELECT 1 FROM ?? p WHERE p.mission=r.mission AND p.content_key=r.content_key
          AND (p.created_at,p.oid)<(r.created_at,r.oid) LIMIT 1) IS NULL`,
        [brief.eligibility]
      )
  }

  // The event range stays fixed while the editor pages. Eligibility is always
  // checked against the current public graph, including on historical reads.
  async research(m: Mission, actor: Actor, id: string, query: ResearchQuery) {
    const { editorial: brief } = await m.service()
    if (!brief) throw new SwarmException('editor_unavailable', 403)
    return db.transaction(
      async (trx) => {
        const pass = await this.#owned(m, actor, id, trx, brief, true)
        if (!pass.ready) throw new SwarmException('reservation_unavailable')
        const { view, offset = 0, before, scope, reportType, q, from, until } = query
        if (view === 'journal') {
          const editions = await this.editions(m, trx, brief, { offset, limit: 11 })
          return {
            editions: editions.slice(0, 10).map(({ published, title, subtitle, items }) => ({
              published,
              title,
              subtitle,
              items,
            })),
            nextOffset: editions.length > 10 ? offset + 10 : null,
          }
        }
        // Page the publication index before checking eligibility or filters. Even
        // a window with no matches advances past the last publication examined.
        const events = this.#publishedEvents(trx, m.slug, pass.through)
        if (view === 'changes') events.where('e.seq', '>=', pass.first)
        if (before) events.where('e.seq', '<', before)
        const rows = await events
          .select('e.seq')
          .orderBy('e.seq', 'desc')
          .limit(config.pageSize + 1)
        if (!rows.length) return { reports: [], next: null }
        const window = rows.slice(0, config.pageSize).map((row) => row.seq)
        const reports = this.#publications(trx, m.slug, brief, pass.through)
          .whereIn('e.seq', window)
          .select('r.oid', 'e.seq', 'e.created_at')
        if (view === 'discoveries') reports.whereNotNull('r.category')
        if (scope) reports.where('r.scope', scope)
        if (reportType || q)
          reports.join('contributions as c', function () {
            this.on('c.mission', 'r.mission').andOn('c.oid', 'r.oid')
          })
        if (reportType)
          reports.where('c.visible', true).whereRaw('c.types @> ARRAY[?]::text[]', [reportType])
        if (q) reports.whereRaw("c.search @@ websearch_to_tsquery('english',?)", [q])
        const date = (day: NonNullable<ResearchQuery['from']>) =>
          Date.UTC(day.year, day.month - 1, day.day)
        if (from) reports.where('e.created_at', '>=', new Date(date(from)))
        if (until) reports.where('e.created_at', '<', new Date(date(until) + 86400000))
        const page = await reports.orderBy('e.seq', 'desc')
        const facts = await brief.facts(
          m.slug,
          page.map((r) => r.oid),
          trx
        )
        const byId = new Map(facts.map((f) => [f.oid, f]))
        return {
          reports: page.flatMap((row) => {
            const fact = byId.get(row.oid)
            if (!fact) return []
            const { oid, scope: goal, types, summary, status, details, measurement } = fact
            return [
              {
                oid,
                scope: goal,
                types,
                summary,
                status,
                details,
                measurement,
                published: row.created_at,
                fresh: BigInt(row.seq) >= BigInt(pass.first),
              },
            ]
          }),
          next: rows.length > window.length ? String(window.at(-1)) : null,
        }
      },
      { isolationLevel: 'repeatable read' }
    )
  }

  #requireReading(brief: EditorialBrief, id: string, receipt?: string) {
    if (receipt !== digest(id + '\n' + brief.prompt.journalReading))
      throw new SwarmException('journal_reading_required', 422)
  }

  // Bind the editor's chosen reports once. Retrying the same selection keeps
  // aliases stable even if a response was lost or two clients raced.
  async select(m: Mission, actor: Actor, id: string, oids: string[], reading?: string) {
    const { editorial: brief } = await m.service()
    if (!brief) throw new SwarmException('editor_unavailable', 403)
    const mission = m.slug
    return db.transaction(async (trx) => {
      const pass = await this.#owned(m, actor, id, trx, brief)
      if (!pass.ready) throw new SwarmException('reservation_unavailable')
      // A journal cannot be submitted without these inputs. Bind the reading
      // receipt to this reservation before accepting any of its evidence.
      if (pass.task === 'journal') this.#requireReading(brief, id, reading)
      const previous = await trx
        .from('editor_inputs')
        .where({ mission, reservation: id })
        .orderBy('ordinal')
      if (
        previous.length &&
        (previous.length !== oids.length || previous.some((row, i) => row.oid !== oids[i]))
      )
        throw new SwarmException('sources_already_selected')
      const published = await this.#publications(trx, mission, brief, pass.through)
        .whereIn('e.entity', oids)
        .select('e.entity', 'e.seq')
      const allPublished = new Set(published.map((row) => row.entity)).size === oids.length
      if (!allPublished && !previous.length)
        throw new SwarmException('unknown_research_source', 422)
      const fresh = new Set(
        published.filter((row) => BigInt(row.seq) >= BigInt(pass.first)).map((row) => row.entity)
      )
      const eligible = await brief.facts(mission, oids, trx)
      const byId = new Map(eligible.map((f) => [f.oid, f]))
      if (previous.some((row) => byId.get(row.oid)?.fingerprint !== row.fingerprint))
        throw new SwarmException('research_changed')
      if (byId.size !== oids.length || !allPublished)
        throw new SwarmException('unknown_research_source', 422)
      const facts = oids.map((oid) => byId.get(oid)!)
      if (
        pass.task === 'journal' &&
        !facts.some((f) => fresh.has(f.oid) && !f.types.includes('hypothesis'))
      )
        throw new SwarmException('fresh_evidence_required', 422)
      const relations = await trx
        .from('edges')
        .where({ mission })
        .whereIn('dependent', oids)
        .whereIn('source', oids)
        .whereNot('relation', 'base')
        .orderBy(['dependent', 'source', 'relation'])
        .select('source', 'dependent', 'relation')
      const alias = (oid: string) => 'S' + (oids.indexOf(oid) + 1)
      const reports = facts.map(({ oid, scope, types, summary, status, measurement, details }) => ({
        id: alias(oid),
        fresh: fresh.has(oid),
        scope,
        types,
        summary,
        status,
        measurement,
        details,
        links: relations
          .filter((r) => r.dependent === oid)
          .map((r) => ({ relation: r.relation, target: alias(r.source) })),
      }))
      if (Buffer.byteLength(JSON.stringify(reports)) > config.maxBytes)
        throw new SwarmException('select_fewer_sources', 422)
      if (!previous.length) {
        await trx.table('editor_inputs').multiInsert(
          facts.map(({ oid, fingerprint }, ordinal) => ({
            mission,
            reservation: id,
            ordinal,
            oid,
            fingerprint,
          }))
        )
      }
      return { facts: reports }
    })
  }

  async submit(m: Mission, actor: Actor, id: string, edition: Edition) {
    const mission = m.slug
    const { editorial } = await m.service()
    if (!editorial) throw new SwarmException('editor_unavailable', 403)
    const result = await db.transaction(async (trx) => {
      const pass = await this.#owned(m, actor, id, trx, editorial)
      if (!pass.ready) throw new SwarmException('reservation_unavailable')
      const changes = [...edition.retire, ...edition.highlights.map((h) => h.slot)]
      if (
        (pass.task !== 'journal' && (edition.title || edition.reading)) ||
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
      // A skip without selected evidence consumes this review period too.
      if (pass.task === 'journal' && (edition.reading || (!inputs.length && !edition.title)))
        this.#requireReading(editorial, id, edition.reading)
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
      if (edition.title && !facts.length) throw new SwarmException('missing_research_sources', 422)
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
        if (card.slot.startsWith('method') && evidence.every((f) => f.types.includes('hypothesis')))
          throw new SwarmException('untested_method', 422)
        editorial.check(card.title + ' ' + card.description, evidence)
        return { ...card, position: edition.items.length + 1 + i, evidence }
      })
      const publish = Boolean(edition.title || changes.length)
      if (edition.title) {
        editorial.check(edition.title + ' ' + edition.subtitle, [])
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
        if (edition.title) {
          await trx.table('editor_blocks').multiInsert([
            {
              mission,
              edition: id,
              position: 0,
              kind: 'headline',
              drawing: edition.drawing,
              headline: edition.title,
              body: edition.subtitle,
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
