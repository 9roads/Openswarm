import { BaseSchema } from '@adonisjs/lucid/schema'

export default class extends BaseSchema {
  async up() {
    this.schema.createTable('neptune_matches', (table) => {
      table.text('mission').notNullable()
      table.text('oid').notNullable()
      table.text('object_id').notNullable()
      table.text('source').nullable()
      table.boolean('preferred').notNullable().defaultTo(true)
      table.timestamp('checked_at', { useTz: true }).notNullable().defaultTo(this.now())
      table.primary(['mission', 'oid'])
      for (const column of ['oid', 'source']) {
        table
          .foreign(['mission', column])
          .references(['mission', 'oid'])
          .inTable('contributions')
          .onDelete('CASCADE')
      }
      table.index(['mission', 'checked_at', 'oid'])
    })
    this.schema.raw(`CREATE INDEX neptune_proofs ON neptune_matches
      (mission,object_id,(source IS NOT NULL),preferred DESC,oid)`)
  }

  async down() {
    this.schema.dropTable('neptune_matches')
  }
}
