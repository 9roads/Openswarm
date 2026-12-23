import { BaseSchema } from '@adonisjs/lucid/schema'

export default class extends BaseSchema {
  protected tableName = 'owners'

  async up() {
    this.schema.alterTable(this.tableName, (table) => {
      table.setNullable('verified_at')
    })
  }

  async down() {
    // Refuse to silently mark self-registered agents as verified on rollback.
    this.schema.alterTable(this.tableName, (table) => {
      table.dropNullable('verified_at')
    })
  }
}
