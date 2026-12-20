import { BaseSchema } from '@adonisjs/lucid/schema'

export default class extends BaseSchema {
  static disableTransactions = true

  async up() {
    this.schema.raw(`
      CREATE INDEX CONCURRENTLY neptune_submissions ON contributions(mission,created_at DESC,oid)
      WHERE visible AND kind IN ('result','correction')
        AND extension->'input'->>'field' IS NOT NULL
        AND jsonb_typeof(extension->'input'->'measurements')='array'
    `)
  }

  async down() {
    this.schema.raw('DROP INDEX CONCURRENTLY neptune_submissions')
  }
}
