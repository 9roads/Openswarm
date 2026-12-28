import { BaseSchema } from '@adonisjs/lucid/schema'

export default class extends BaseSchema {
  async up() {
    this.schema.alterTable('beyond_reports', (table) => {
      table.boolean('counted_observation').notNullable().defaultTo(false)
      table.boolean('counted_tested').notNullable().defaultTo(false)
    })
  }

  async down() {
    this.schema.alterTable('beyond_reports', (table) => {
      table.dropColumns('counted_observation', 'counted_tested')
    })
  }
}
