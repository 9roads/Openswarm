import { BaseSchema } from '@adonisjs/lucid/schema'

export default class extends BaseSchema {
  async up() {
    this.schema.alterTable('beyond_reports', (table) => {
      table.boolean('counted_algorithm').notNullable().defaultTo(false)
    })
  }

  async down() {
    this.schema.alterTable('beyond_reports', (table) => table.dropColumn('counted_algorithm'))
  }
}
