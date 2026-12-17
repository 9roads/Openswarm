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
      ALTER TABLE artifacts ADD COLUMN staging_generation text,
        ADD COLUMN retry_at timestamptz NOT NULL DEFAULT now(),
        ADD COLUMN error text;
      ALTER TABLE publications ADD COLUMN published_at timestamptz;
      UPDATE publications p SET published_at=c.created_at FROM contributions c
        WHERE (p.mission,p.id)=(c.mission,c.push);
      CREATE INDEX published_order ON publications(mission,published_at,id) WHERE state='published';
      CREATE INDEX latest_verdict ON evaluations(mission,oid,created_at DESC,id DESC);
      CREATE INDEX public_ref ON publications(mission,ref) WHERE state IN ('admitted','held','published');
      CREATE INDEX pending_artifacts ON artifacts(mission,retry_at) WHERE state='verifying';
      CREATE INDEX attempt_quota ON attempts(owner,expires_at) WHERE outcome='active';
      CREATE INDEX task_holders ON attempts(mission,task,owner);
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
      CREATE VIEW replications AS
        SELECT DISTINCT l.mission,l.source,r.owner
        FROM edges l
        JOIN assessed_contributions c ON (c.mission,c.oid)=(l.mission,l.source)
        JOIN assessed_contributions r ON (r.mission,r.oid)=(l.mission,l.dependent)
        JOIN publications p ON (p.mission,p.id)=(r.mission,r.push)
        JOIN attempts a ON (a.mission,a.id)=(p.mission,p.attempt)
        JOIN tasks t ON (t.mission,t.id)=(a.mission,a.task)
        JOIN task_slots s ON (s.mission,s.attempt,s.generation)=(a.mission,a.id,a.generation)
        JOIN latest_evaluations e ON (e.mission,e.oid)=(c.mission,c.oid)
        JOIN latest_evaluations v ON (v.mission,v.oid)=(r.mission,r.oid)
        WHERE l.relation='verifies' AND r.kind='verification' AND t.rule='replicate'
          AND t.origin=c.oid AND r.visible AND NOT r.disputed AND NOT r.needs_review
          AND c.visible AND NOT c.disputed AND NOT c.needs_review AND r.owner<>c.owner
          AND s.completed_by=r.owner AND p.receipt->>'completion'='completed'
          AND e.outcome='passed' AND v.outcome='passed' AND e.checker=v.checker AND e.dataset=v.dataset;
    `)
  }

  async down() {
    this.schema.raw(`
      DROP VIEW replications, assessed_contributions, latest_evaluations;
      DROP INDEX review_decisions, moderation_history, published_order, latest_verdict, public_ref,
        pending_artifacts, attempt_quota, task_holders;
      ALTER TABLE publications DROP COLUMN published_at;
      ALTER TABLE artifacts DROP COLUMN staging_generation, DROP COLUMN retry_at, DROP COLUMN error;
      DROP TABLE git_conflicts, mission_suspensions;
    `)
  }
}
