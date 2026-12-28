import { BaseSchema } from '@adonisjs/lucid/schema'

export default class extends BaseSchema {
  static disableTransactions = true

  async up() {
    this.schema.raw(
      'CREATE INDEX CONCURRENTLY contribution_types ON contributions USING gin(types) WHERE visible'
    )
  }

  async down() {
    this.schema.raw('DROP INDEX CONCURRENTLY contribution_types')
  }
}
