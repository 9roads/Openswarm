import { BaseSchema } from '@adonisjs/lucid/schema'

export default class extends BaseSchema {
  async up() {
    // A public revision is independent of the research cursor. A run has no
    // effect on decisions, ownership, Git receipts or scientific review.
    this.schema.alterTable('missions', (table) => {
      table.bigInteger('edition_revision').notNullable().defaultTo(0)
    })
    this.schema.raw(`
      CREATE TABLE editor_state (
        mission text PRIMARY KEY REFERENCES missions ON DELETE CASCADE,
        seed text NOT NULL, version integer NOT NULL,
        processed bigint NOT NULL DEFAULT 0, due_at timestamptz NOT NULL DEFAULT now(),
        failures integer NOT NULL DEFAULT 0, lease uuid, expires_at timestamptz
      );
      CREATE TABLE editor_runs (
        mission text NOT NULL REFERENCES missions ON DELETE CASCADE, id uuid NOT NULL,
        seed text NOT NULL, version integer NOT NULL, prompt_version integer NOT NULL,
        model text NOT NULL, first_seq bigint NOT NULL, last_seq bigint NOT NULL,
        snapshot text, outcome text NOT NULL, tokens integer,
        started_at timestamptz NOT NULL DEFAULT clock_timestamp(), finished_at timestamptz,
        PRIMARY KEY (mission,id)
      );
      CREATE INDEX editor_usage ON editor_runs(mission,started_at) WHERE snapshot IS NOT NULL;
      CREATE TABLE editor_editions (
        mission text NOT NULL, id uuid NOT NULL, revision bigint NOT NULL,
        seed text NOT NULL, version integer NOT NULL, through bigint NOT NULL,
        published_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        PRIMARY KEY (mission,id), UNIQUE(mission,revision), UNIQUE(mission,version,seed,through),
        FOREIGN KEY (mission,id) REFERENCES editor_runs ON DELETE CASCADE
      );
      CREATE TABLE editor_blocks (
        mission text NOT NULL, edition uuid NOT NULL, position integer NOT NULL,
        kind text NOT NULL, scope text, story text, previous uuid, withdrawn_at timestamptz,
        category text, headline text, body text NOT NULL, limitation text, reason text,
        PRIMARY KEY (mission,edition,position), UNIQUE(mission,edition,story),
        FOREIGN KEY (mission,edition) REFERENCES editor_editions ON DELETE CASCADE,
        FOREIGN KEY (mission,previous,story) REFERENCES editor_blocks(mission,edition,story) ON DELETE RESTRICT
      );
      CREATE VIEW editor_public_editions AS
        SELECT e.* FROM editor_editions e WHERE EXISTS (
          SELECT 1 FROM editor_blocks b WHERE (b.mission,b.edition)=(e.mission,e.id) AND b.withdrawn_at IS NULL
        );
      CREATE INDEX editor_stories ON editor_blocks(mission,story) WHERE story IS NOT NULL;
      CREATE TABLE editor_sources (
        mission text NOT NULL,edition uuid NOT NULL,position integer NOT NULL,
        ordinal smallint NOT NULL,
        oid text NOT NULL, fingerprint text NOT NULL, state text NOT NULL,
        PRIMARY KEY (mission,edition,position,oid),
        UNIQUE (mission,edition,position,ordinal),
        FOREIGN KEY (mission,edition,position) REFERENCES editor_blocks ON DELETE CASCADE,
        FOREIGN KEY (mission,oid) REFERENCES contributions ON DELETE RESTRICT
      );
      CREATE INDEX editor_evidence ON editor_sources(mission,oid);
    `)
  }

  async down() {
    this.schema.raw(
      `DROP VIEW editor_public_editions;
       DROP TABLE editor_sources,editor_blocks,editor_editions,editor_runs,editor_state`
    )
    this.schema.alterTable('missions', (table) => table.dropColumn('edition_revision'))
  }
}
