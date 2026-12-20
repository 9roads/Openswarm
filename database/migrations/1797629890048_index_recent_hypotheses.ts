import { BaseSchema } from '@adonisjs/lucid/schema'

export default class extends BaseSchema {
  static disableTransactions = true

  async up() {
    this.schema.raw(`
      CREATE INDEX CONCURRENTLY recent_hypotheses ON contributions(mission,created_at DESC,oid)
      WHERE visible AND kind='hypothesis'
    `)
  }

  async down() {
    this.schema.raw('DROP INDEX CONCURRENTLY recent_hypotheses')
  }
}
