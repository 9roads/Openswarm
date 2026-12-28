import { BaseSchema } from '@adonisjs/lucid/schema'

export default class extends BaseSchema {
  protected tableName = 'beyond_reports'

  async up() {
    this.schema.alterTable(this.tableName, (table) => {
      table.boolean('counted_completion').notNullable().defaultTo(false)
    })
    // Only the final public tip can represent an investigation. The attempt
    // has advanced before review, but its publication receipt is still pending.
    this.schema.raw(`
      CREATE VIEW beyond_completions AS
        SELECT r.mission,r.oid FROM beyond_public r
        JOIN contributions c USING (mission,oid)
        JOIN publications p ON (p.mission,p.id)=(c.mission,c.push)
        JOIN attempts a ON (a.mission,a.id,a.tip)=(p.mission,p.attempt,r.oid)
        WHERE p.action='complete' AND a.outcome='completed'
    `)
  }

  async down() {
    this.schema.raw('DROP VIEW beyond_completions')
    this.schema.alterTable(this.tableName, (table) => {
      table.dropColumn('counted_completion')
    })
  }
}
