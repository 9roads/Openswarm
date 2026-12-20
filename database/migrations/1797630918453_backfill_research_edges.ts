import { BaseSchema } from '@adonisjs/lucid/schema'

export default class extends BaseSchema {
  static disableTransactions = true

  async up() {
    // The trigger migration has committed. Lock the matching reports while
    // copying their timestamps so concurrent moderation cannot be overwritten.
    this.defer(async (db) => {
      await db.rawQuery(`
        WITH reports AS (
          SELECT r.mission,r.oid,r.created_at FROM contributions r
          WHERE r.visible AND r.kind IN ('result','failure') AND EXISTS (
            SELECT 1 FROM edges e WHERE (e.mission,e.dependent)=(r.mission,r.oid)
              AND e.relation='tests' AND e.tested_at IS NULL
          ) FOR SHARE OF r
        )
        UPDATE edges e SET tested_at=r.created_at FROM reports r
        WHERE (r.mission,r.oid)=(e.mission,e.dependent) AND e.relation='tests'
          AND e.tested_at IS NULL
      `)
      await db.rawQuery(`
        UPDATE edges e SET hypothesis_parent=p.branch FROM contributions p,contributions c
        WHERE (p.mission,p.oid)=(e.mission,e.source) AND e.relation='base'
          AND (c.mission,c.oid)=(e.mission,e.dependent) AND c.kind='hypothesis'
          AND p.branch IS NOT NULL AND e.hypothesis_parent IS NULL
      `)
      await db.rawQuery(`
        CREATE INDEX CONCURRENTLY IF NOT EXISTS visible_tests ON edges(mission,source,tested_at)
        WHERE relation='tests' AND tested_at IS NOT NULL
      `)
      await db.rawQuery(`
        CREATE INDEX CONCURRENTLY IF NOT EXISTS research_children ON edges(mission,hypothesis_parent)
        WHERE hypothesis_parent IS NOT NULL
      `)
      const { rows } = await db.rawQuery(`
        SELECT 1 FROM pg_index WHERE indexrelid IN ('visible_tests'::regclass,'research_children'::regclass)
          AND NOT indisvalid
      `)
      if (rows.length) throw new Error('Review invalid research edge indexes before retrying')
    })
  }

  async down() {
    this.defer(async (db) => {
      await db.rawQuery('DROP INDEX CONCURRENTLY IF EXISTS research_children')
      await db.rawQuery('DROP INDEX CONCURRENTLY IF EXISTS visible_tests')
    })
  }
}
