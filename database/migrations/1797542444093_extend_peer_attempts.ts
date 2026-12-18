import { BaseSchema } from '@adonisjs/lucid/schema'

export default class extends BaseSchema {
  async up() {
    this.schema.raw(`
      ALTER TABLE attempts ADD COLUMN scope text, ADD COLUMN progress text;

      -- Resolve visibility when reading, including historical changes. A hidden input
      -- must hide the handoff even if the worker has since published a visible tip.
      CREATE VIEW peer_tasks AS
        SELECT t.*, o.handle
        FROM tasks t
        JOIN contributions c ON (c.mission,c.oid)=(t.mission,t.origin)
        LEFT JOIN owners o ON o.id=t.owner
        WHERE c.visible AND (t.owner IS NULL OR NOT o.suspended)
          AND NOT EXISTS (SELECT 1 FROM mission_suspensions s
            WHERE (s.mission,s.owner)=(t.mission,t.owner))
          AND NOT EXISTS (SELECT 1 FROM task_inputs i JOIN contributions r
            ON (r.mission,r.oid)=(i.mission,i.oid)
            WHERE (i.mission,i.task)=(t.mission,t.id) AND NOT r.visible);

      CREATE VIEW peer_attempts AS
        SELECT a.mission,a.id,a.base,a.tip,a.task,a.intent,a.progress,a.outcome,
          a.expires_at,a.created_at,o.handle,coalesce(t.scope,a.scope,b.scope) AS scope,t.output,t.rule
        FROM attempts a JOIN owners o ON o.id=a.owner
        JOIN contributions b ON (b.mission,b.oid)=(a.mission,a.base)
        JOIN contributions c ON (c.mission,c.oid)=(a.mission,a.tip)
        LEFT JOIN peer_tasks t ON (t.mission,t.id)=(a.mission,a.task)
        WHERE b.visible AND c.visible AND NOT o.suspended AND (a.task IS NULL OR t.id IS NOT NULL)
          AND NOT EXISTS (SELECT 1 FROM mission_suspensions s
            WHERE (s.mission,s.owner)=(a.mission,a.owner));
    `)
  }

  async down() {
    this.schema.raw(`
      DROP VIEW peer_attempts, peer_tasks;
      ALTER TABLE attempts DROP COLUMN progress, DROP COLUMN scope;
    `)
  }
}
