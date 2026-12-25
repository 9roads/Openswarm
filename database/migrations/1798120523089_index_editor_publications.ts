import { BaseSchema } from '@adonisjs/lucid/schema'

export default class extends BaseSchema {
  static disableTransactions = true

  async up() {
    this.schema.raw(`
      CREATE INDEX CONCURRENTLY IF NOT EXISTS editor_publication
      ON mission_events(mission,entity,seq) WHERE type='published'
    `)
  }

  async down() {
    this.schema.raw('DROP INDEX CONCURRENTLY IF EXISTS editor_publication')
  }
}
