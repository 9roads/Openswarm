import { BaseSchema } from '@adonisjs/lucid/schema'

export default class extends BaseSchema {
  async up() {
    this.schema.raw(`
      UPDATE editor_runs SET outcome='expired', finished_at=clock_timestamp()
        WHERE finished_at IS NULL;
      UPDATE editor_state SET lease=NULL, expires_at=NULL;
      ALTER TABLE editor_state DROP CONSTRAINT editor_state_pkey,
        ADD COLUMN task text NOT NULL DEFAULT 'update',
        ADD PRIMARY KEY (mission,task);
      ALTER TABLE editor_runs ALTER COLUMN model DROP NOT NULL,
        ADD COLUMN agent uuid REFERENCES agents(id) ON DELETE RESTRICT,
        ADD COLUMN task text NOT NULL DEFAULT 'update';
      ALTER TABLE editor_editions DROP CONSTRAINT editor_editions_mission_version_seed_through_key,
        ADD COLUMN task text NOT NULL DEFAULT 'update',
        ADD UNIQUE (mission,version,seed,through,task);

      -- Keep the daily archive and its cursor. Each collection can review
      -- the full graph on its first pass, even on an existing installation.
      CREATE TABLE editor_inputs (
        mission text NOT NULL, reservation uuid NOT NULL, ordinal smallint NOT NULL,
        oid text NOT NULL, fingerprint text NOT NULL,
        PRIMARY KEY (mission,reservation,ordinal),
        FOREIGN KEY (mission,reservation) REFERENCES editor_runs ON DELETE CASCADE,
        FOREIGN KEY (mission,oid) REFERENCES contributions ON DELETE RESTRICT
      );
    `)
  }

  async down() {
    // Refuse to discard editor attribution or merge different task histories.
    this.schema.raw(`
      DO $$ BEGIN
        IF EXISTS(SELECT 1 FROM editor_runs WHERE agent IS NOT NULL) THEN
          RAISE EXCEPTION 'Cannot remove editor agent history';
        END IF;
      END $$;
      DROP TABLE editor_inputs;
      ALTER TABLE editor_editions DROP COLUMN task, ADD UNIQUE (mission,version,seed,through);
      ALTER TABLE editor_runs DROP COLUMN task, DROP COLUMN agent, ALTER COLUMN model SET NOT NULL;
      DELETE FROM editor_state WHERE task <> 'update';
      ALTER TABLE editor_state DROP COLUMN task, ADD PRIMARY KEY (mission);
    `)
  }
}
