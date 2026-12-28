import { BaseSchema } from '@adonisjs/lucid/schema'

export default class extends BaseSchema {
  protected tableName = 'missions'

  async up() {
    this.schema.alterTable(this.tableName, (table) => {
      // flow-allow flow-schema-design, flow-validation-layers: operators also set the rate directly in PostgreSQL, outside Ace validation.
      table.smallint('exploration_percent').notNullable().defaultTo(10).checkBetween([0, 100])
    })
  }

  async down() {
    this.schema.alterTable(this.tableName, (table) => {
      table.dropColumn('exploration_percent')
    })
  }
}
