import { BaseSchema } from '@adonisjs/lucid/schema'

export default class extends BaseSchema {
  async up() {
    this.schema.alterTable('contributions', (table) => {
      table.specificType('types', 'text[]')
    })
    // Classify existing reports across all missions only from recorded evidence.
    // The internal kind column indexes the workflow shared by all result types.
    this.defer(async (db) => {
      await db.rawQuery(`
        UPDATE contributions SET types = CASE
          WHEN kind IN ('result','correction','failure')
            AND extension#>>'{digests,observation.json}' IS NOT NULL
            THEN CASE WHEN kind='result' THEN ARRAY['observation'] ELSE ARRAY[kind,'observation'] END
          WHEN kind <> 'result' THEN ARRAY[kind]
          ELSE ARRAY['other'] END
      `)
    })
    this.schema.alterTable('contributions', (table) => table.dropNullable('types'))
    this.schema.raw(`
      UPDATE mission_events e SET data = (e.data - 'kind') || jsonb_build_object('types', c.types)
      FROM contributions c WHERE e.type = 'published' AND (e.mission,e.entity) = (c.mission,c.oid)
    `)
  }

  async down() {
    this.schema.raw(`
      UPDATE mission_events e SET data = (e.data - 'types') || jsonb_build_object('kind', c.kind)
      FROM contributions c WHERE e.type = 'published' AND (e.mission,e.entity) = (c.mission,c.oid)
    `)
    this.schema.alterTable('contributions', (table) => table.dropColumn('types'))
  }
}
