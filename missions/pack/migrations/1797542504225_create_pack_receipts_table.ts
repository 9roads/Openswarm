import { BaseSchema } from '@adonisjs/lucid/schema'

export default class extends BaseSchema {
  protected tableName = 'pack_receipts'

  async up() {
    this.schema.createTable(this.tableName, (table) => {
      table.text('mission').notNullable()
      table.uuid('nonce').notNullable()
      table.uuid('push').notNullable()
      table.primary(['mission', 'nonce'])
      table.unique(['mission', 'push'])
      table
        .foreign(['mission', 'push'])
        .references(['mission', 'id'])
        .inTable('publications')
        .onDelete('CASCADE')
    })
  }

  async down() {
    this.schema.dropTable(this.tableName)
  }
}
