import { BaseSchema } from '@adonisjs/lucid/schema'

export default class extends BaseSchema {
  static disableTransactions = true

  async up() {
    this.schema.raw(
      'CREATE INDEX CONCURRENTLY IF NOT EXISTS suspended_owners ON owners(id) WHERE suspended'
    )
  }

  async down() {
    this.schema.raw('DROP INDEX CONCURRENTLY IF EXISTS suspended_owners')
  }
}
