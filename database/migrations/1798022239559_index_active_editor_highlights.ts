import { BaseSchema } from '@adonisjs/lucid/schema'

export default class extends BaseSchema {
  static disableTransactions = true

  async up() {
    this.schema.raw(`CREATE UNIQUE INDEX CONCURRENTLY active_editor_highlights
      ON editor_blocks(mission,story) WHERE kind='highlight' AND withdrawn_at IS NULL`)
  }

  async down() {
    this.schema.raw('DROP INDEX CONCURRENTLY IF EXISTS active_editor_highlights')
  }
}
