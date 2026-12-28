import { BaseSchema } from '@adonisjs/lucid/schema'

export default class extends BaseSchema {
  // Deploy with writers paused (docs/deployment.md). Commit the schema change
  // separately so this data pass never holds the ALTER TABLE lock.
  async up() {
    this.defer(async (db) => {
      await db.from('missions').where('slug', 'beyond-neptune').forUpdate().first()
      await db.rawQuery(`
        WITH eligible AS MATERIALIZED (
          SELECT oid FROM beyond_completions WHERE mission='beyond-neptune'
        ), flags AS (
          UPDATE beyond_reports SET counted_completion=oid IN (SELECT oid FROM eligible)
          WHERE mission='beyond-neptune'
            AND counted_completion<>(oid IN (SELECT oid FROM eligible))
        )
        INSERT INTO beyond_counts(mission,metric,amount)
        SELECT m.slug,'completed',(SELECT count(*) FROM eligible)
        FROM missions m WHERE m.slug='beyond-neptune'
        ON CONFLICT (mission,metric) DO UPDATE SET amount=excluded.amount
      `)
    })
  }

  async down() {
    this.defer(async (db) => {
      const mission = 'beyond-neptune'
      await db.from('missions').where('slug', mission).forUpdate().first()
      await db
        .from('beyond_reports')
        .where({ mission, counted_completion: true })
        .update({ counted_completion: false })
      await db.from('beyond_counts').where({ mission, metric: 'completed' }).delete()
    })
  }
}
