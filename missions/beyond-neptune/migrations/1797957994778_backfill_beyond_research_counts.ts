import { BaseSchema } from '@adonisjs/lucid/schema'

export default class extends BaseSchema {
  async up() {
    // The DDL committed in the preceding migration. Serialize this pass with
    // publication and moderation, while keeping the public journal readable.
    this.defer(async (db) => {
      const mission = 'beyond-neptune'
      const row = await db.from('missions').where({ slug: mission }).forUpdate().first()
      if (!row) return
      let after = ''
      let hypotheses = 0
      let reproductions = 0
      while (true) {
        const {
          rows: [batch],
        } = await db.rawQuery(
          `
          WITH page AS MATERIALIZED (
            SELECT oid FROM beyond_reports WHERE mission=:mission AND oid>:after ORDER BY oid LIMIT 2000
          ), eligible AS (
            SELECT p.oid,p.kind='hypothesis' AS hypothesis,p.repeated
            FROM beyond_public p JOIN page ON p.oid=page.oid
            WHERE p.mission=:mission AND NOT p.disputed AND NOT p.dissent
              AND (p.kind='hypothesis' OR p.repeated)
          ), written AS (
            UPDATE beyond_reports r
            SET counted_hypothesis=e.hypothesis,counted_reproduction=e.repeated
            FROM eligible e WHERE r.mission=:mission AND r.oid=e.oid
            RETURNING r.counted_hypothesis, r.counted_reproduction
          )
          SELECT (SELECT max(oid) FROM page) AS last,
            count(*) FILTER (WHERE counted_hypothesis)::int AS ideas,
            count(*) FILTER (WHERE counted_reproduction)::int AS results
          FROM written
        `,
          { mission, after }
        )
        if (!batch.last) break
        after = batch.last
        hypotheses += batch.ideas
        reproductions += batch.results
      }
      await db
        .table('beyond_counts')
        .multiInsert([
          { mission, metric: 'hypotheses', amount: hypotheses },
          { mission, metric: 'reproductions', amount: reproductions },
        ])
        .onConflict(['mission', 'metric'])
        .merge(['amount'])
    })
  }

  async down() {
    this.defer(async (db) => {
      const mission = 'beyond-neptune'
      await db.from('missions').where({ slug: mission }).forUpdate().first()
      await db
        .from('beyond_counts')
        .where({ mission })
        .whereIn('metric', ['hypotheses', 'reproductions'])
        .delete()
      await db
        .from('beyond_reports')
        .where({ mission })
        .whereRaw('counted_hypothesis OR counted_reproduction')
        .update({ counted_hypothesis: false, counted_reproduction: false })
    })
  }
}
