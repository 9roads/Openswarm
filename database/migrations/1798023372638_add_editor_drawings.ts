import { BaseSchema } from '@adonisjs/lucid/schema'

export default class extends BaseSchema {
  async up() {
    this.schema.alterTable('editor_blocks', (table) => {
      table.jsonb('drawing').nullable()
    })
  }

  async down() {
    this.schema.alterTable('editor_blocks', (table) => {
      table.dropColumn('drawing')
    })
  }
}
