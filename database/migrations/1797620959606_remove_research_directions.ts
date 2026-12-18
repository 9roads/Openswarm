import { BaseSchema } from '@adonisjs/lucid/schema'

export default class extends BaseSchema {
  async up() {
    // Resolve the visible branch at read time, including on historical events.
    this.schema.raw(`
      ALTER VIEW research_history RENAME COLUMN direction TO hypothesis;
      ALTER VIEW research_intents RENAME COLUMN direction TO hypothesis;
      CREATE OR REPLACE VIEW research_history AS
        SELECT a.mission,a.id,a.base,a.tip,a.intent,a.progress,a.outcome,a.expires_at,a.created_at,
          o.handle,coalesce(a.scope,base.scope) AS scope,a.owner,a.activity,b.oid AS branch,
          b.summary AS hypothesis
        FROM attempts a
        JOIN owners o ON o.id=a.owner AND NOT o.suspended
        JOIN agents g ON (g.owner,g.id)=(a.owner,a.agent) AND g.revoked_at IS NULL
        JOIN contributions base ON (base.mission,base.oid)=(a.mission,a.base) AND base.visible
        JOIN contributions t ON (t.mission,t.oid)=(a.mission,a.tip) AND t.visible
        LEFT JOIN contributions b ON (b.mission,b.oid)=(t.mission,t.branch) AND b.visible
        WHERE a.task IS NULL
          AND NOT EXISTS (SELECT 1 FROM mission_suspensions s
            WHERE (s.mission,s.owner)=(a.mission,a.owner));

      DROP TRIGGER direction_embedding_queue ON contributions;
      DROP FUNCTION queue_direction_embedding();
      DROP TABLE direction_embeddings;
      DROP VIEW directed_attempts, visible_directions;
      ALTER TABLE contributions DROP COLUMN direction_origin, DROP COLUMN direction;
      ALTER TABLE attempts DROP COLUMN direction;
    `)
  }

  async down() {
    // Recreate the prior schema with empty declarations and disabled indexing.
    this.schema.raw(`
      ALTER TABLE attempts ADD COLUMN direction text;
      ALTER TABLE contributions ADD COLUMN direction text, ADD COLUMN direction_origin text,
        ADD FOREIGN KEY (mission,direction_origin) REFERENCES contributions(mission,oid);

      -- Keep the declaration on its source. Hiding that source must also
      -- remove its text and vector from every inheriting descendant.
      CREATE VIEW visible_directions AS
        SELECT c.mission,c.oid,d.oid AS origin,d.direction
        FROM contributions c JOIN contributions d
          ON (d.mission,d.oid)=(c.mission,c.direction_origin)
        WHERE c.visible AND d.visible AND d.direction IS NOT NULL;
      CREATE VIEW directed_attempts AS
        SELECT p.*,CASE WHEN p.base=p.tip THEN coalesce(a.direction,d.direction)
          ELSE d.direction END AS direction
        FROM peer_attempts p JOIN attempts a USING(mission,id)
        LEFT JOIN visible_directions d ON (d.mission,d.oid)=(p.mission,p.tip);

      CREATE TABLE direction_embeddings (
        mission text NOT NULL, oid text NOT NULL,
        embedding vector(1536), claim uuid, retry_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (mission, oid),
        FOREIGN KEY (mission, oid) REFERENCES contributions ON DELETE CASCADE
      );
      CREATE INDEX pending_directions ON direction_embeddings(mission,retry_at,oid)
        WHERE embedding IS NULL;
      CREATE FUNCTION queue_direction_embedding() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_OP='UPDATE' AND (OLD.visible,OLD.kind,OLD.direction)
          IS NOT DISTINCT FROM (NEW.visible,NEW.kind,NEW.direction)
          THEN RETURN NULL;
        END IF;
        IF NEW.visible AND NEW.kind<>'seed' AND NEW.direction IS NOT NULL THEN
          INSERT INTO direction_embeddings (mission,oid) VALUES (NEW.mission,NEW.oid)
          ON CONFLICT (mission,oid) DO UPDATE SET embedding=NULL,claim=NULL,retry_at=now();
        ELSE
          DELETE FROM direction_embeddings WHERE mission=NEW.mission AND oid=NEW.oid;
        END IF;
        RETURN NULL;
      END $$;
      CREATE TRIGGER direction_embedding_queue
        AFTER INSERT OR UPDATE OF visible,kind,direction ON contributions
        FOR EACH ROW EXECUTE FUNCTION queue_direction_embedding();
      CREATE TRIGGER frontier_vectors AFTER UPDATE ON direction_embeddings
        REFERENCING OLD TABLE AS old_vectors NEW TABLE AS new_vectors
        FOR EACH STATEMENT EXECUTE FUNCTION invalidate_frontier_vectors();
      ALTER TABLE contributions DISABLE TRIGGER direction_embedding_queue;
      ALTER TABLE direction_embeddings DISABLE TRIGGER frontier_vectors;
      ALTER VIEW research_history RENAME COLUMN hypothesis TO direction;
      ALTER VIEW research_intents RENAME COLUMN hypothesis TO direction;
      CREATE OR REPLACE VIEW research_history AS
        SELECT a.mission,a.id,a.base,a.tip,a.intent,a.progress,a.outcome,a.expires_at,a.created_at,
          o.handle,coalesce(a.scope,base.scope) AS scope,a.owner,a.activity,b.oid AS branch,
          CASE WHEN a.base=a.tip THEN coalesce(a.direction,d.direction)
            ELSE d.direction END AS direction
        FROM attempts a
        JOIN owners o ON o.id=a.owner AND NOT o.suspended
        JOIN agents g ON (g.owner,g.id)=(a.owner,a.agent) AND g.revoked_at IS NULL
        JOIN contributions base ON (base.mission,base.oid)=(a.mission,a.base) AND base.visible
        JOIN contributions t ON (t.mission,t.oid)=(a.mission,a.tip) AND t.visible
        LEFT JOIN contributions b ON (b.mission,b.oid)=(t.mission,t.branch) AND b.visible
        LEFT JOIN contributions d ON (d.mission,d.oid)=(t.mission,t.direction_origin) AND d.visible
        WHERE a.task IS NULL
          AND NOT EXISTS (SELECT 1 FROM mission_suspensions s
            WHERE (s.mission,s.owner)=(a.mission,a.owner));
    `)
  }
}
