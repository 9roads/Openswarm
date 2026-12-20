import { BaseSchema } from '@adonisjs/lucid/schema'

export default class extends BaseSchema {
  static disableTransactions = true

  async up() {
    this.schema.raw(`
      CREATE INDEX CONCURRENTLY develop_history ON attempts(mission,created_at DESC,id)
      WHERE task IS NULL AND activity='develop'
    `)
  }

  async down() {
    this.schema.raw('DROP INDEX CONCURRENTLY develop_history')
  }
}
