import { BaseSchema } from '@adonisjs/lucid/schema'

export default class extends BaseSchema {
  static disableTransactions = true

  async up() {
    this.schema.raw(`
      CREATE INDEX CONCURRENTLY beyond_recent_findings ON beyond_reports(mission,claim,finding_at DESC,oid)
      WHERE item IS NOT NULL
    `)
  }

  async down() {
    this.schema.raw('DROP INDEX CONCURRENTLY beyond_recent_findings')
  }
}
