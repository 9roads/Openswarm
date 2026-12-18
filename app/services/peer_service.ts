import db from '@adonisjs/lucid/services/db'
import type Mission from '#models/mission'
import type { Activity } from '#types/discovery'
import BoundPage from '#lib/bound_page'

export default class PeerService {
  async active(m: Mission, offset = 0, limit = 8) {
    const rows = await db
      .from('research_intents')
      .where({ mission: m.slug, outcome: 'active' })
      .whereRaw('expires_at>statement_timestamp()')
      .orderBy('created_at', 'desc')
      .orderBy('id')
      .offset(offset)
      .limit(limit === 4 ? limit : limit + 1)
      .select(
        'id',
        'base',
        'tip',
        'scope',
        'activity',
        'branch',
        'intent',
        'hypothesis',
        'progress',
        'handle as owner',
        'expires_at as expires'
      )
    return this.#page<Activity>(rows, offset, limit)
  }

  #page<T>(rows: T[], offset: number, limit: number) {
    const { items } = BoundPage.take(rows.slice(0, limit), offset, limit === 4 ? 5000 : 12000)
    return { items, next: rows.length > items.length ? offset + items.length : null }
  }

  async reviews(m: Mission, sources: string[]) {
    const { rows } = await db.rawQuery(
      `SELECT c.oid,c.disputed,c.needs_review AS "needsReview",
        ARRAY(SELECT e.dependent FROM edges e JOIN contributions d
          ON (e.mission,e.dependent)=(d.mission,d.oid)
          WHERE (e.mission,e.source)=(c.mission,c.oid) AND e.relation IN ('corrects','refutes')
            AND d.visible ORDER BY d.created_at DESC,d.oid LIMIT 3) AS notices
        FROM assessed_contributions c WHERE c.mission=? AND c.visible
          AND c.oid=ANY(?::text[]) AND (c.disputed OR c.needs_review) ORDER BY c.oid`,
      [m.slug, sources]
    )
    return { items: rows }
  }

  async changes(m: Mission, since = '0') {
    // Limit before filtering to advance over hidden events, including entire hidden pages.
    // Hydrate only the latest public status, never stale copies of moderated text.
    const { rows } = await db.rawQuery(
      `WITH page AS (
        SELECT mission,seq,type,entity,created_at,data,
          CASE WHEN type IN ('started','claimed','progress','renewed','released','completed','expired')
            THEN entity::uuid END AS attempt
        FROM mission_events WHERE mission=? AND seq>? ORDER BY seq LIMIT 33
      )
      SELECT p.seq,p.type,p.entity,p.created_at AS created,p.data - 'task' AS data,
        ((p.attempt IS NULL OR a.id IS NOT NULL) AND p.type <> 'task_created'
          AND NOT EXISTS (SELECT 1 FROM contributions c WHERE c.mission=p.mission AND NOT c.visible
            AND c.oid IN (p.entity,p.data->>'base',p.data->>'oid',p.data->>'by'))) AS visible,
        CASE WHEN a.id IS NOT NULL THEN jsonb_build_object(
          'owner',a.handle,'scope',a.scope,'tip',a.tip,'progress',a.progress,'intent',a.intent,'hypothesis',a.hypothesis,
          'outcome',CASE WHEN a.outcome='active' AND a.expires_at<=statement_timestamp()
             THEN 'expired' ELSE a.outcome END)
          || jsonb_build_object('activity',i.activity,'decision',i.decision,'branch',a.branch) END AS latest
      FROM page p
      LEFT JOIN research_history a ON (a.mission,a.id)=(p.mission,p.attempt)
      LEFT JOIN attempts i ON (i.mission,i.id)=(a.mission,a.id)
      ORDER BY p.seq`,
      [m.slug, since]
    )
    let remaining = 12000
    let consumed = 0
    const events = []
    for (const { visible, latest, ...event } of rows.slice(0, 32)) {
      if (visible) {
        if (latest) event.latest = latest
        const bytes = Buffer.byteLength(JSON.stringify(event)) + 1
        if (bytes > remaining) break
        remaining -= bytes
        events.push(event)
      }
      consumed++
    }
    return {
      events,
      cursor: String(rows[consumed - 1]?.seq ?? since),
      more: rows.length > consumed,
    }
  }
}
