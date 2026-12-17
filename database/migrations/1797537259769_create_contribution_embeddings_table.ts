import { BaseSchema } from '@adonisjs/lucid/schema'

export default class extends BaseSchema {
  async up() {
    this.schema.raw(`
      CREATE EXTENSION IF NOT EXISTS vector;
      CREATE TABLE contribution_embeddings (
        mission text NOT NULL, oid text NOT NULL,
        embedding vector(1536), claim uuid, retry_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (mission, oid),
        FOREIGN KEY (mission, oid) REFERENCES contributions ON DELETE CASCADE
      );
      CREATE INDEX pending_embeddings ON contribution_embeddings(mission, retry_at, oid)
        WHERE embedding IS NULL;
      CREATE INDEX ready_embeddings ON contribution_embeddings(mission, oid)
        WHERE embedding IS NOT NULL;
      CREATE INDEX nearest_embeddings ON contribution_embeddings
        USING hnsw (embedding vector_cosine_ops) WHERE embedding IS NOT NULL;

      -- Maintain the queue alongside publication, moderation and restore. Replaying
      -- identical text must preserve both completed work and in-flight claims.
      CREATE FUNCTION queue_contribution_embedding() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_OP='UPDATE' AND (OLD.visible,OLD.kind,OLD.title,OLD.scope,OLD.summary,OLD.tags)
          IS NOT DISTINCT FROM (NEW.visible,NEW.kind,NEW.title,NEW.scope,NEW.summary,NEW.tags)
          THEN RETURN NULL;
        END IF;
        IF NEW.visible AND NEW.kind<>'seed' THEN
          INSERT INTO contribution_embeddings (mission,oid) VALUES (NEW.mission,NEW.oid)
          ON CONFLICT (mission,oid) DO UPDATE SET embedding=NULL,claim=NULL,retry_at=now();
        ELSE
          DELETE FROM contribution_embeddings WHERE mission=NEW.mission AND oid=NEW.oid;
        END IF;
        RETURN NULL;
      END $$;
      CREATE TRIGGER contribution_embedding_queue
        AFTER INSERT OR UPDATE OF visible,kind,title,scope,summary,tags ON contributions
        FOR EACH ROW EXECUTE FUNCTION queue_contribution_embedding();
    `)
  }

  async down() {
    this.schema.raw(`
      DROP TRIGGER contribution_embedding_queue ON contributions;
      DROP FUNCTION queue_contribution_embedding();
      DROP TABLE contribution_embeddings;
    `)
  }
}
