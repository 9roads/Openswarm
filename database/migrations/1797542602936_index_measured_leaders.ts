import { BaseSchema } from '@adonisjs/lucid/schema'

export default class extends BaseSchema {
  async up() {
    this.schema.raw(`
      CREATE INDEX measured_leaders ON evaluations(mission,dataset,checker,measured,oid)
        WHERE authority='automatic' AND outcome='passed' AND measured IS NOT NULL;
    `)
  }

  async down() {
    this.schema.raw('DROP INDEX measured_leaders')
  }
}
