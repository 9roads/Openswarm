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
        mission text NOT NULL REFERENCES missions ON DELETE CASCADE,
        version integer NOT NULL,
        processed bigint NOT NULL DEFAULT 0, due_at timestamptz NOT NULL DEFAULT now(),
        lease uuid, expires_at timestamptz, task text NOT NULL, PRIMARY KEY (mission,task)
      );
      CREATE TABLE editor_runs (
        mission text NOT NULL REFERENCES missions ON DELETE CASCADE, id uuid NOT NULL,
        version integer NOT NULL, prompt_version integer NOT NULL,
        first_seq bigint NOT NULL, last_seq bigint NOT NULL,
        snapshot text, outcome text NOT NULL,
        started_at timestamptz NOT NULL DEFAULT clock_timestamp(), finished_at timestamptz,
        agent uuid NOT NULL REFERENCES agents(id) ON DELETE RESTRICT, task text NOT NULL,
        PRIMARY KEY (mission,id)
      );
      CREATE TABLE editor_inputs (
        mission text NOT NULL, reservation uuid NOT NULL, ordinal smallint NOT NULL,
        oid text NOT NULL, fingerprint text NOT NULL,
        PRIMARY KEY (mission,reservation,ordinal),
        FOREIGN KEY (mission,reservation) REFERENCES editor_runs ON DELETE CASCADE,
        FOREIGN KEY (mission,oid) REFERENCES contributions ON DELETE RESTRICT
      );
      CREATE TABLE editor_editions (
        mission text NOT NULL, id uuid NOT NULL, revision bigint NOT NULL,
        version integer NOT NULL, through bigint NOT NULL,
        published_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        task text NOT NULL, PRIMARY KEY (mission,id), UNIQUE(mission,revision),
        UNIQUE(mission,version,through,task),
        FOREIGN KEY (mission,id) REFERENCES editor_runs ON DELETE CASCADE
      );
      CREATE TABLE editor_blocks (
        mission text NOT NULL, edition uuid NOT NULL, position integer NOT NULL,
        kind text NOT NULL, story text, withdrawn_at timestamptz,
        headline text, body text NOT NULL, drawing jsonb,
        PRIMARY KEY (mission,edition,position), UNIQUE(mission,edition,story),
        FOREIGN KEY (mission,edition) REFERENCES editor_editions ON DELETE CASCADE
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
      CREATE INDEX editorial_events ON mission_events(mission,seq)
        WHERE type IN ('published','disputed','policy_changed','restored','conflict');
      CREATE INDEX contribution_author ON contributions(mission,owner,oid);
      CREATE INDEX editor_publication ON mission_events(mission,entity,seq) WHERE type='published';
      CREATE UNIQUE INDEX active_editor_highlights
        ON editor_blocks(mission,story) WHERE kind='highlight' AND withdrawn_at IS NULL;
    `)
  }

  async down() {
    this.schema.raw(`
      DROP INDEX editorial_events, contribution_author, editor_publication;
      DROP TABLE editor_sources,editor_blocks,editor_editions,editor_inputs,editor_runs,editor_state
    `)
    this.schema.alterTable('missions', (table) => table.dropColumn('edition_revision'))
  }
}
