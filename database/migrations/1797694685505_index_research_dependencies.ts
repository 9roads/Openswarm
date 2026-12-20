import { BaseSchema } from '@adonisjs/lucid/schema'

export default class extends BaseSchema {
  static disableTransactions = true

  async up() {
    // Limit the sibling lookup to research dependencies, even when a
    // hypothesis has many more tests or data citations than children.
    this.schema.raw(`
      CREATE INDEX CONCURRENTLY research_dependencies ON edges(mission,source,dependent)
      WHERE relation IN ('base','builds_on')
    `)
  }

  async down() {
    this.schema.raw('DROP INDEX CONCURRENTLY research_dependencies')
  }
}
