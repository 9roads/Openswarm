import { BaseSchema } from '@adonisjs/lucid/schema'

export default class extends BaseSchema {
  protected tableName = 'beyond_reports'

  async up() {
    this.schema.alterTable(this.tableName, (table) => {
      table.boolean('counted_hypothesis').notNullable().defaultTo(false)
      table.boolean('counted_reproduction').notNullable().defaultTo(false)
    })
  }

  async down() {
    this.schema.alterTable(this.tableName, (table) => {
      table.dropColumns('counted_hypothesis', 'counted_reproduction')
    })
  }
}
