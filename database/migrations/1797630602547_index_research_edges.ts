import { BaseSchema } from '@adonisjs/lucid/schema'

export default class extends BaseSchema {
  async up() {
    // Git replay inserts edges after their endpoints. Index the nearest parent
    // of each hypothesis and the publication time of each visible test.
    this.schema.raw(`
      ALTER TABLE edges ADD COLUMN tested_at timestamptz, ADD COLUMN hypothesis_parent text;

      CREATE FUNCTION index_research_edge() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.relation='tests' THEN
          SELECT created_at INTO NEW.tested_at FROM contributions
          WHERE (mission,oid)=(NEW.mission,NEW.dependent)
            AND visible AND kind IN ('result','failure');
        ELSE
          SELECT p.branch INTO NEW.hypothesis_parent FROM contributions p
          JOIN contributions c ON (c.mission,c.oid)=(p.mission,NEW.dependent)
          WHERE (p.mission,p.oid)=(NEW.mission,NEW.source) AND c.kind='hypothesis';
        END IF;
        RETURN NEW;
      END $$;

      CREATE TRIGGER index_research_edge BEFORE INSERT ON edges
        FOR EACH ROW WHEN (NEW.relation IN ('base','tests')) EXECUTE FUNCTION index_research_edge();

      CREATE FUNCTION refresh_test_report() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        UPDATE edges SET tested_at=CASE WHEN NEW.visible AND NEW.kind IN ('result','failure')
          THEN NEW.created_at END
        WHERE (mission,dependent)=(NEW.mission,NEW.oid) AND relation='tests';
        RETURN NULL;
      END $$;

      CREATE TRIGGER refresh_test_report AFTER UPDATE OF visible,kind,created_at ON contributions
        FOR EACH ROW WHEN ((OLD.visible,OLD.kind,OLD.created_at) IS DISTINCT FROM
                           (NEW.visible,NEW.kind,NEW.created_at))
        EXECUTE FUNCTION refresh_test_report();

      CREATE INDEX visible_tests ON edges(mission,source,tested_at)
        WHERE relation='tests' AND tested_at IS NOT NULL;
      CREATE INDEX research_children ON edges(mission,hypothesis_parent)
        WHERE hypothesis_parent IS NOT NULL;
    `)
  }

  async down() {
    this.schema.raw(`
      DROP TRIGGER refresh_test_report ON contributions;
      DROP FUNCTION refresh_test_report();
      DROP TRIGGER index_research_edge ON edges;
      DROP FUNCTION index_research_edge();
      ALTER TABLE edges DROP COLUMN tested_at, DROP COLUMN hypothesis_parent;
    `)
  }
}
