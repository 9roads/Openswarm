import { BaseSchema } from '@adonisjs/lucid/schema'

export default class extends BaseSchema {
  async up() {
    this.schema.raw(`
      CREATE INDEX moderation_history ON moderation_events(mission,oid,id DESC);
      CREATE TABLE mission_suspensions (
        mission text NOT NULL REFERENCES missions ON DELETE RESTRICT,
        owner integer NOT NULL REFERENCES owners ON DELETE RESTRICT,
        PRIMARY KEY(mission,owner)
      );
      CREATE TABLE git_conflicts (
        mission text NOT NULL REFERENCES missions ON DELETE RESTRICT,
        ref_name text NOT NULL, observed text, expected text, reason text NOT NULL,
        first_seen timestamptz NOT NULL DEFAULT clock_timestamp(),
        last_seen timestamptz NOT NULL DEFAULT clock_timestamp(),
        PRIMARY KEY(mission,ref_name)
      );
      ALTER TABLE publications ADD COLUMN published_at timestamptz;
      CREATE INDEX published_order ON publications(mission,published_at,id) WHERE state='published';
      CREATE INDEX latest_verdict ON evaluations(mission,oid,created_at DESC,id DESC);
      CREATE INDEX public_ref ON publications(mission,ref) WHERE state IN ('admitted','held','published');
      CREATE INDEX pending_artifacts ON artifacts(mission,retry_at) WHERE state='verifying';
      CREATE INDEX attempt_quota ON attempts(owner,expires_at) WHERE outcome='active';
      CREATE VIEW latest_evaluations AS
        SELECT DISTINCT ON (mission,oid) * FROM evaluations WHERE authority='automatic'
        ORDER BY mission,oid,created_at DESC,id DESC;
      CREATE INDEX review_decisions ON moderation_events(mission,oid,action,id DESC)
        INCLUDE (created_at) WHERE action IN ('disputed','resolve');
      -- Look up the bounded set of direct inputs when reading a record. A
      -- dispute never rewrites an unbounded number of children under lock.
      -- A later resolution of this child acknowledges prior disputes. A
      -- correction is independent evidence against the cited source.
      CREATE VIEW assessed_contributions AS
        SELECT c.*, EXISTS (
          SELECT 1 FROM edges e
          JOIN contributions s ON (s.mission,s.oid)=(e.mission,e.source)
          JOIN LATERAL (
            SELECT id,created_at FROM moderation_events d
            WHERE (d.mission,d.oid)=(e.mission,e.source) AND action='disputed'
            ORDER BY id DESC LIMIT 1
          ) latest ON true
          WHERE (e.mission,e.dependent)=(c.mission,c.oid)
            AND (s.disputed OR latest.created_at>=c.created_at)
            AND NOT EXISTS (
              SELECT 1 FROM edges x
              WHERE (x.mission,x.source,x.dependent)=(e.mission,e.source,e.dependent)
                AND x.relation IN ('corrects','refutes'))
            AND NOT EXISTS (
              SELECT 1 FROM moderation_events r WHERE (r.mission,r.oid)=(c.mission,c.oid)
                AND r.action='resolve' AND r.id>latest.id)
        ) AS needs_review FROM contributions c;
    `)
  }

  async down() {
    this.schema.raw(`
      DROP VIEW assessed_contributions, latest_evaluations;
      DROP INDEX review_decisions, moderation_history, published_order, latest_verdict, public_ref,
        pending_artifacts, attempt_quota;
      ALTER TABLE publications DROP COLUMN published_at;
      DROP TABLE git_conflicts, mission_suspensions;
    `)
  }
}
