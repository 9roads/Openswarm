import { BaseSchema } from '@adonisjs/lucid/schema'

export default class extends BaseSchema {
  static disableTransactions = true

  async up() {
    this.schema.raw(`
      CREATE INDEX CONCURRENTLY neptune_support ON contributions(mission,oid)
      WHERE visible AND extension->'metadata'->>'check' IS NOT NULL
        AND extension->'metadata'->>'outcome'='supports'
    `)
  }

  async down() {
    this.schema.raw('DROP INDEX CONCURRENTLY neptune_support')
  }
}
