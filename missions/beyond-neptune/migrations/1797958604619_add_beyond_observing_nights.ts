import { BaseSchema } from '@adonisjs/lucid/schema'

export default class extends BaseSchema {
  async up() {
    // ISO dates retain the exact UTC day from the validated measurement.
    // A repeat has no exposures of its own.
    this.schema.raw(`
      ALTER TABLE beyond_reports ADD COLUMN counted_days text[] NOT NULL DEFAULT '{}';
      CREATE TABLE beyond_nights (
        mission text NOT NULL REFERENCES missions ON DELETE CASCADE,
        day text NOT NULL, reports bigint NOT NULL, PRIMARY KEY (mission,day)
      );
      CREATE VIEW beyond_observing_days AS
        SELECT p.mission,p.oid,ARRAY(
          SELECT DISTINCT left(m->>'utcMidpoint',10)
          FROM jsonb_array_elements(c.extension#>'{input,observation,measurements}') m
          WHERE m->>'kind' IN ('detection','upper-limit') ORDER BY 1
        ) AS days
        FROM beyond_public p JOIN contributions c ON (c.mission,c.oid)=(p.mission,p.oid)
        WHERE NOT p.disputed AND NOT p.dissent AND cardinality(p.exposures)>0;
    `)
  }

  async down() {
    this.schema.raw(`
      DROP VIEW beyond_observing_days;
      DROP TABLE beyond_nights;
      ALTER TABLE beyond_reports DROP COLUMN counted_days;
    `)
  }
}
