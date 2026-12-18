import { BaseSchema } from '@adonisjs/lucid/schema'

export default class extends BaseSchema {
  async up() {
    // Writers invalidate a generation inside their existing transaction. Vector
    // updates use a separate key so they never wait for the publication writer.
    this.schema.raw(`
      CREATE TABLE frontier_inputs (
        mission text NOT NULL REFERENCES missions ON DELETE CASCADE,
        vectors boolean NOT NULL, revision bigint NOT NULL,
        PRIMARY KEY (mission, vectors)
      );
      CREATE FUNCTION invalidate_frontier() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        INSERT INTO frontier_inputs VALUES
          (COALESCE(NEW.mission, OLD.mission), false, txid_current())
        ON CONFLICT (mission,vectors) DO UPDATE SET revision=EXCLUDED.revision
          WHERE frontier_inputs.revision<>EXCLUDED.revision;
        RETURN NULL;
      END $$;
      CREATE TRIGGER frontier_records AFTER INSERT OR UPDATE OR DELETE ON contributions
        FOR EACH ROW EXECUTE FUNCTION invalidate_frontier();
      CREATE TRIGGER frontier_graph AFTER INSERT OR UPDATE OR DELETE ON edges
        FOR EACH ROW EXECUTE FUNCTION invalidate_frontier();
      CREATE TRIGGER frontier_results AFTER INSERT OR UPDATE OR DELETE ON evaluations
        FOR EACH ROW EXECUTE FUNCTION invalidate_frontier();
      CREATE TRIGGER frontier_reviews AFTER INSERT OR UPDATE OR DELETE ON moderation_events
        FOR EACH ROW EXECUTE FUNCTION invalidate_frontier();
      -- Insertion/removal of queue entries accompanies contribution writes.
      -- Claiming a batch alone does not change any vector. Invalidate once
      -- after the whole batch so no vector row locks follow the revision lock.
      CREATE FUNCTION invalidate_frontier_vectors() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        INSERT INTO frontier_inputs
          SELECT DISTINCT n.mission, true, txid_current() FROM new_vectors n
          JOIN old_vectors o USING (mission, oid)
          WHERE n.embedding IS DISTINCT FROM o.embedding
        ON CONFLICT (mission,vectors) DO UPDATE SET revision=EXCLUDED.revision;
        RETURN NULL;
      END $$;
      CREATE TRIGGER frontier_vectors AFTER UPDATE ON contribution_embeddings
        REFERENCING OLD TABLE AS old_vectors NEW TABLE AS new_vectors
        FOR EACH STATEMENT EXECUTE FUNCTION invalidate_frontier_vectors();

      CREATE TABLE frontier_snapshots (
        mission text PRIMARY KEY REFERENCES missions ON DELETE CASCADE,
        generation text NOT NULL, policy text NOT NULL, landscape jsonb NOT NULL
      );
      CREATE TABLE frontier_items (
        mission text NOT NULL REFERENCES frontier_snapshots ON DELETE CASCADE,
        oid text NOT NULL, score double precision NOT NULL,
        family integer, family_size integer NOT NULL,
        descendants integer NOT NULL, reuse_owners integer NOT NULL,
        PRIMARY KEY (mission,oid),
        FOREIGN KEY (mission,oid) REFERENCES contributions ON DELETE CASCADE
      );
    `)
  }

  async down() {
    this.schema.raw(`
      DROP TABLE frontier_items, frontier_snapshots;
      DROP TRIGGER frontier_vectors ON contribution_embeddings;
      DROP TRIGGER frontier_reviews ON moderation_events;
      DROP TRIGGER frontier_results ON evaluations;
      DROP TRIGGER frontier_graph ON edges;
      DROP TRIGGER frontier_records ON contributions;
      DROP FUNCTION invalidate_frontier_vectors(), invalidate_frontier();
      DROP TABLE frontier_inputs;
    `)
  }
}
