import { BaseSchema } from '@adonisjs/lucid/schema'

export default class extends BaseSchema {
  protected tableName = 'attempts'

  private renameActivity(from: 'research' | 'develop', to: 'research' | 'develop') {
    this.defer(async (db) => {
      await db.from(this.tableName).where('activity', from).update({ activity: to })
      await db
        .from('mission_events')
        .where('type', 'started')
        .whereRaw("data->>'activity' = ?", [from])
        .update({ data: db.raw("jsonb_set(data, '{activity}', to_jsonb(?::text))", [to]) })
    })
    this.schema.raw(`
      CREATE OR REPLACE VIEW active_researchers AS
        SELECT DISTINCT ON (mission,owner) mission,owner,tip,branch
        FROM research_intents WHERE activity='${to}' AND branch IS NOT NULL
        ORDER BY mission,owner,created_at DESC,id
    `)
  }

  async up() {
    this.renameActivity('research', 'develop')
  }

  async down() {
    this.renameActivity('develop', 'research')
  }
}
