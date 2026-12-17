import { BaseSchema } from '@adonisjs/lucid/schema'

export default class extends BaseSchema {
  async up() {
    this.schema.raw(`
      CREATE INDEX device_expiry ON device_logins(expires_at);
      CREATE INDEX slot_holder ON task_slots(mission,attempt) WHERE completed_by IS NULL;
      CREATE INDEX attempts_on_tip ON attempts(mission,tip,expires_at) WHERE outcome='active';
      CREATE INDEX recent_work ON attempts(mission,created_at DESC) WHERE outcome='active';
      CREATE INDEX recent_attempts ON attempts(mission,expires_at) WHERE outcome='active';
      CREATE INDEX proposal_count ON tasks(mission,owner) WHERE status='open';
      CREATE INDEX review_origin ON tasks(mission,origin) WHERE status='open' AND rule='review';
      CREATE INDEX receipt_usage ON publications(mission,owner,admitted_at) INCLUDE(bytes)
        WHERE admitted_at IS NOT NULL;
      CREATE INDEX pinned_artifacts ON contribution_artifacts(mission,artifact);
      CREATE INDEX contribution_receipt ON contributions(mission,push);
      CREATE INDEX mission_scope ON contributions(mission,scope) WHERE visible AND kind<>'seed';
      CREATE INDEX recent_records ON contributions(mission,created_at DESC,oid)
        WHERE visible AND kind<>'seed';
      CREATE INDEX artifact_pending ON artifacts(mission,owner) WHERE state IN ('pending','verifying');
      CREATE INDEX artifact_cleanup ON artifacts(mission,created_at)
        WHERE state IN ('pending','verified','failed','deleting');

      CREATE INDEX artifact_backlog ON artifacts(mission,state,created_at)
        WHERE state IN ('pending','verifying','failed','deleting');
      CREATE INDEX suspension_history ON moderation_events(mission,owner,id DESC)
        INCLUDE (action) WHERE action IN ('suspend','reinstate');

      ALTER TABLE missions ADD COLUMN artifact_bytes bigint NOT NULL DEFAULT 0;
      CREATE TABLE artifact_usage (
        mission text NOT NULL REFERENCES missions ON DELETE RESTRICT,
        owner integer NOT NULL REFERENCES owners ON DELETE RESTRICT,
        bytes bigint NOT NULL, PRIMARY KEY(mission,owner)
      );
      INSERT INTO artifact_usage(mission,owner,bytes)
        SELECT mission,owner,sum(size) FROM artifacts WHERE state<>'deleted' GROUP BY mission,owner;
      UPDATE missions m SET artifact_bytes=u.bytes FROM (
        SELECT mission,sum(bytes) AS bytes FROM artifact_usage GROUP BY mission
      ) u WHERE m.slug=u.mission;

      CREATE INDEX verified_results ON contributions(mission,created_at DESC,oid)
        WHERE visible AND checker_outcome='passed' AND kind IN ('result','correction')
        AND NOT disputed;
      CREATE INDEX unresolved_records ON contributions(mission,created_at DESC,oid)
        WHERE visible AND (checker_outcome='failed' OR disputed OR kind='verification');
    `)
  }

  async down() {
    this.schema.raw(`
      DROP TABLE artifact_usage;
      ALTER TABLE missions DROP COLUMN artifact_bytes;
      DROP INDEX device_expiry, slot_holder, attempts_on_tip, recent_work, recent_attempts,
        proposal_count, review_origin, receipt_usage, pinned_artifacts, contribution_receipt,
        mission_scope, recent_records, artifact_pending, artifact_cleanup, artifact_backlog, suspension_history;
    `)
  }
}
