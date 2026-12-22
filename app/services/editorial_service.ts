import { inject } from '@adonisjs/core'
import db from '@adonisjs/lucid/services/db'
import logger from '@adonisjs/core/services/logger'
import { randomUUID } from 'node:crypto'
import config from '#config/editor'
import type Mission from '#models/mission'
import { digest } from '#lib/protocol'
import type { ReviewSelection, Trx } from '#types/swarm'
import type { EditorialBrief, EditorialPass, EditorialSnapshot, StoredEdition } from '#types/editor'
import { editionValidator, type Edition } from '#validators/edition'
import EditorialProviderService from '#services/editorial_provider_service'

// Older formats count towards spend but cannot appear in the daily archive.
const promptVersion = 4
const updates = ['published', 'disputed', 'policy_changed', 'restored', 'conflict']

@inject()
export default class EditorialService {
  constructor(private provider: EditorialProviderService) {}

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

  // The server privately binds the entire edition to the supplied reports.
  // Never send the model’s input references to the public page.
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
        WHERE e.mission=? AND e.seed=? AND e.version=? AND r.prompt_version=?
          AND (?='' OR e.id=nullif(?,'')::uuid)
        ORDER BY e.revision DESC LIMIT ? OFFSET ?
      )
      SELECT p.id,p.published_at,p.headline,
        CASE WHEN ? THEN '[]'::json ELSE (
          SELECT json_agg(json_build_object('title',b.headline,'description',b.body) ORDER BY b.position)
          FROM editor_blocks b WHERE (b.mission,b.edition)=(p.mission,p.id) AND b.kind='item'
        ) END AS items,
        json_agg(json_build_object('oid',s.oid,'fingerprint',s.fingerprint)) AS sources
      FROM page p JOIN editor_sources s ON (s.mission,s.edition)=(p.mission,p.id)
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

  async scheduled(m: Mission, deadline: number) {
    if (!config.enabled || !config.dailyCalls || deadline - Date.now() < config.timeout + 2000)
      return
    let pass: EditorialPass | undefined
    const mission = m.slug
    try {
      const { editorial: brief } = await m.service()
      if (!brief) return
      pass = await this.#reserve(m)
      if (!pass) return
      const snapshot = await this.#snapshot(m, pass, brief)
      if (!snapshot.facts.length) {
        await this.#finish(m, pass, snapshot, { headline: null, items: [] }, null)
        return
      }
      if (
        Buffer.byteLength(snapshot.prompt) > config.maxBytes ||
        Date.now() + config.timeout + 1000 > deadline
      )
        throw new Error('Editorial input deferred')
      await this.#authorizeDispatch(m, pass, snapshot.prompt)
      // Inference never runs under a database lock.
      const { output, tokens } = await this.provider.generate(brief.instructions, snapshot.prompt)
      const edition = await editionValidator.validate(output)
      await this.#finish(m, pass, snapshot, edition, tokens)
    } catch {
      logger.warn({ mission }, 'Editorial update deferred')
      if (!pass) return
      try {
        await db.transaction(async (trx) => {
          const state = await trx
            .from('editor_state')
            .where({ mission, lease: pass!.id })
            .whereRaw('expires_at>clock_timestamp()')
            .forUpdate()
            .first()
          if (!state) return
          await trx
            .from('editor_state')
            .where({ mission, lease: pass!.id })
            .update({
              failures: state.failures + 1,
              lease: null,
              expires_at: null,
              due_at: trx.raw("now()+ ? * interval '5 minutes'", [
                Math.min(72, 2 ** state.failures),
              ]),
            })
          await trx
            .from('editor_runs')
            .where({ mission, id: pass!.id })
            .update({ outcome: 'deferred', finished_at: trx.raw('now()') })
        })
      } catch {
        // An unavailable database leaves a short lease for the next reconciliation.
        logger.warn({ mission }, 'Editorial lease left to expire')
      }
    }
  }

  // Cancel dispatch if visibility changed while assembling the snapshot.
  async #authorizeDispatch(m: Mission, pass: EditorialPass, prompt: string) {
    await db.transaction(async (trx) => {
      await this.#ensureCurrent(m, pass, trx)
      const rows = await trx
        .from('editor_runs')
        .where({ mission: m.slug, id: pass.id, outcome: 'reserved' })
        .update({ snapshot: digest(prompt), outcome: 'generating' })
        .returning('id')
      if (!rows.length) throw new Error('Editorial pass unavailable')
    })
  }

  async #ensureCurrent(m: Mission, pass: EditorialPass, trx: Trx) {
    const mission = m.slug
    await m.lock(trx)
    const state = await trx
      .from('editor_state')
      .where({ mission, lease: pass.id })
      .whereRaw('expires_at>clock_timestamp()')
      .forUpdate()
      .first()
    if (!state) throw new Error('Expired editor lease')
    if (
      await trx
        .from('mission_events')
        .where({ mission })
        .where('seq', '>', pass.through)
        .whereIn('type', updates)
        .first()
    )
      throw new Error('Research changed')
  }

  async #reserve(m: Mission): Promise<EditorialPass | undefined> {
    const mission = m.slug
    return db.transaction(async (trx) => {
      const active = await m.lock(trx)
      const identity = { mission, seed: m.seed, version: m.version }
      // Scope the cursor to the actual science protocol and seed. Older
      // editions stay archived, and their provider calls still count.
      await trx
        .from('editor_state')
        .where({ mission })
        .where((q) => q.whereNot('seed', m.seed).orWhereNot('version', m.version))
        .delete()
      await trx.table('editor_state').insert(identity).onConflict('mission').ignore()
      const state = await trx
        .from('editor_state')
        .where(identity)
        .whereRaw('due_at<=now() AND (lease IS NULL OR expires_at<=now())')
        .forUpdate()
        .first()
      if (!state) return
      if (state.lease) {
        await trx
          .from('editor_runs')
          .where({ mission, id: state.lease })
          .update({ outcome: 'expired', finished_at: trx.raw('now()') })
        await trx
          .from('editor_state')
          .where({ mission, lease: state.lease })
          .update({ lease: null, expires_at: null })
      }
      const first = await trx
        .from('mission_events')
        .where({ mission })
        .where('seq', '>', state.processed)
        .whereIn('type', updates)
        .orderBy('seq')
        .first()
      const seen = String(active.next_seq)
      if (!first) {
        await trx
          .from('editor_state')
          .where(identity)
          .update({
            processed: seen,
            lease: null,
            expires_at: null,
            due_at: trx.raw("now()+interval '24 hours'"),
          })
        return
      }
      const usage = await trx
        .from('editor_runs')
        .where({ mission })
        .whereNotNull('snapshot')
        .whereRaw("started_at>now()-interval '24 hours'")
        .count('* as n')
        .first()
      if (Number(usage?.n) >= config.dailyCalls) return
      const pass = { id: randomUUID(), first: String(first.seq), through: seen }
      await trx.table('editor_runs').insert({
        ...identity,
        id: pass.id,
        prompt_version: promptVersion,
        model: config.model,
        first_seq: pass.first,
        last_seq: pass.through,
        outcome: 'reserved',
      })
      await trx
        .from('editor_state')
        .where(identity)
        .update({ lease: pass.id, expires_at: trx.raw("now()+interval '45 seconds'") })
      return pass
    })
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
        }
        return { facts, prompt }
      },
      { isolationLevel: 'repeatable read' }
    )
  }

  async #finish(
    m: Mission,
    pass: EditorialPass,
    snapshot: EditorialSnapshot,
    edition: Edition,
    tokens: number | null
  ) {
    const mission = m.slug
    const { editorial } = await m.service()
    if (!editorial) throw new Error('Editor unavailable')
    const { facts } = snapshot
    if (edition.headline) {
      editorial.check(edition.headline, [])
      editorial.check(
        edition.items.map((item) => item.title + ' ' + item.description).join(' '),
        facts
      )
    }
    await db.transaction(async (trx) => {
      await this.#ensureCurrent(m, pass, trx)
      if (edition.headline) {
        const references = facts.map((f) => f.oid)
        const current = await editorial.facts(mission, references, trx)
        if (
          current.length !== references.length ||
          current.some(
            (f) =>
              !facts.some((before) => before.oid === f.oid && before.fingerprint === f.fingerprint)
          )
        )
          throw new Error('Stale evidence')
        const revision = await m.advanceEdition(trx)
        await trx.table('editor_editions').insert({
          mission,
          id: pass.id,
          seed: m.seed,
          version: m.version,
          revision,
          through: pass.through,
        })
        await trx.table('editor_blocks').multiInsert([
          {
            mission,
            edition: pass.id,
            position: 0,
            kind: 'headline',
            headline: null,
            body: edition.headline,
          },
          ...edition.items.map(({ title, description }, i) => ({
            mission,
            edition: pass.id,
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
            edition: pass.id,
            position: 0,
            oid,
            fingerprint,
          }))
        )
        m.notifyProgress(trx)
      }
      await trx
        .from('editor_runs')
        .where({ mission, id: pass.id })
        .update({
          outcome: edition.headline ? 'published' : 'skipped',
          tokens,
          finished_at: trx.raw('now()'),
        })
      // A late worker can still own the row lock after its lease expires.
      // Let the database clock decide at the last write, rolling the entire
      // edition back if the lease expired while an insert was blocked.
      const advanced = await trx
        .from('editor_state')
        .where({ mission, lease: pass.id })
        .whereRaw('expires_at>clock_timestamp()')
        .update({
          processed: pass.through,
          due_at: trx.raw("now()+interval '24 hours'"),
          lease: null,
          expires_at: null,
          failures: 0,
        })
        .returning('mission')
      if (!advanced.length) throw new Error('Expired editor lease')
    })
  }
}
