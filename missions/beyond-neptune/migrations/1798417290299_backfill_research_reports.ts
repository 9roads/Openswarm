import { BaseSchema } from '@adonisjs/lucid/schema'

export default class extends BaseSchema {
  // Lock the same mission as the writers. Run after the column migration
  // commits so public reads can continue during the historical count.
  #clear() {
    this.schema.raw(`
      SELECT slug FROM missions WHERE slug='beyond-neptune' FOR UPDATE;
      UPDATE beyond_reports SET counted_observation=false, counted_tested=false
      WHERE mission='beyond-neptune' AND (counted_observation OR counted_tested)
        AND EXISTS (SELECT 1 FROM beyond_counts WHERE mission='beyond-neptune' AND metric IN ('observations','tested'));
      DELETE FROM beyond_counts WHERE mission='beyond-neptune' AND metric IN ('observations','tested');
    `)
  }

  async up() {
    this.#clear()
    this.schema.raw(`
      WITH initial AS (
        SELECT p.mission,p.oid,c.types @> ARRAY['observation'] AS observation,
          p.kind='hypothesis' AND EXISTS (
            SELECT 1 FROM edges e JOIN beyond_public t
              ON (t.mission,t.oid)=(e.mission,e.dependent)
            WHERE (e.mission,e.source)=(p.mission,p.oid)
              AND e.relation='tests' AND e.tested_at IS NOT NULL
          ) AS tested
        FROM beyond_public p JOIN contributions c USING(mission,oid)
        WHERE p.mission='beyond-neptune' AND c.visible AND NOT p.disputed AND NOT p.dissent AND
          (p.kind='hypothesis' OR c.types @> ARRAY['observation'])
      ), updated AS (
        UPDATE beyond_reports r SET counted_observation=i.observation,counted_tested=i.tested
        FROM initial i WHERE (i.mission,i.oid)=(r.mission,r.oid) AND (i.observation OR i.tested)
        RETURNING r.mission,r.counted_observation,r.counted_tested
      )
      INSERT INTO beyond_counts(mission,metric,amount)
      SELECT mission,'observations',count(*) FROM updated WHERE counted_observation GROUP BY mission
      UNION ALL
      SELECT mission,'tested',count(*) FROM updated WHERE counted_tested GROUP BY mission
    `)
  }

  async down() {
    this.#clear()
  }
}
