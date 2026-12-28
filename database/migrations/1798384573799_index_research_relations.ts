import { BaseSchema } from '@adonisjs/lucid/schema'

export default class extends BaseSchema {
  static disableTransactions = true

  async up() {
    // Look up a specific relation without scanning every child of a popular source.
    this.schema.raw(
      'CREATE INDEX CONCURRENTLY research_relations ON edges(mission,source,relation,dependent)'
    )
  }

  async down() {
    this.schema.raw('DROP INDEX CONCURRENTLY research_relations')
  }
}
