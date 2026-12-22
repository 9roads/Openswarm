import { BaseSchema } from '@adonisjs/lucid/schema'

export default class extends BaseSchema {
  static disableTransactions = true

  async up() {
    this.schema.raw(`
      CREATE INDEX CONCURRENTLY IF NOT EXISTS editorial_events ON mission_events(mission,seq)
      WHERE type IN ('published','disputed','policy_changed','restored','conflict')
    `)
    this.schema.raw(`
      CREATE INDEX CONCURRENTLY IF NOT EXISTS contribution_author ON contributions(mission,owner,oid)
    `)
  }

  async down() {
    this.schema.raw('DROP INDEX CONCURRENTLY IF EXISTS contribution_author')
    this.schema.raw('DROP INDEX CONCURRENTLY IF EXISTS editorial_events')
  }
}
