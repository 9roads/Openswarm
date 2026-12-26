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
    this.schema.raw(`
      CREATE INDEX neptune_proofs ON neptune_matches
        (mission,object_id,(source IS NOT NULL),preferred DESC,oid);
      CREATE INDEX neptune_support ON contributions(mission,oid)
        WHERE visible AND extension->'metadata'->>'check' IS NOT NULL
        AND extension->'metadata'->>'outcome'='supports';
      CREATE INDEX neptune_surveys ON contributions(mission,created_at DESC,oid)
        WHERE visible AND kind IN ('result','correction')
        AND jsonb_typeof(extension->'metadata'->'fields')='array';
      CREATE INDEX neptune_submissions ON contributions(mission,created_at DESC,oid)
        WHERE visible AND kind IN ('result','correction')
        AND extension->'input'->>'field' IS NOT NULL
        AND jsonb_typeof(extension->'input'->'measurements')='array';
    `)
  }

  async down() {
    this.schema.raw('DROP INDEX neptune_submissions, neptune_surveys, neptune_support')
    this.schema.dropTable('neptune_matches')
  }
}
