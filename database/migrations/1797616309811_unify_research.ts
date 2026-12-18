import { BaseSchema } from '@adonisjs/lucid/schema'

// Historical events and live work share visibility rules, even after expiry.
const history = `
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
            WHERE (s.mission,s.owner)=(a.mission,a.owner))`
const live = "outcome='active' AND expires_at>statement_timestamp()"

export default class extends BaseSchema {
  // Preserve historical attempts, tasks and projections for audits. No new
  // publication should queue a direction vector or refresh a ranking.
  private triggers(action: 'ENABLE' | 'DISABLE') {
    this.schema.raw(`
      ALTER TABLE contributions ${action} TRIGGER direction_embedding_queue;
      ALTER TABLE contributions ${action} TRIGGER frontier_records;
      ALTER TABLE edges ${action} TRIGGER frontier_graph;
      ALTER TABLE evaluations ${action} TRIGGER frontier_results;
      ALTER TABLE moderation_events ${action} TRIGGER frontier_reviews;
      ALTER TABLE direction_embeddings ${action} TRIGGER frontier_vectors;
    `)
  }

  async up() {
    this.triggers('DISABLE')
    this.schema.raw(`
      CREATE VIEW research_history AS ${history};
      CREATE OR REPLACE VIEW research_intents AS
        SELECT * FROM research_history WHERE ${live};

      UPDATE attempts SET outcome='expired' WHERE task IS NOT NULL AND outcome='active';
      UPDATE attempts SET activity='research' WHERE task IS NULL AND activity IS NULL;

      -- Follow only the Git parent. Each nested hypothesis starts its own branch.
      WITH RECURSIVE tree(mission,oid,branch) AS (
        SELECT mission,oid,oid FROM contributions WHERE kind='hypothesis'
        UNION
        SELECT c.mission,c.oid,t.branch FROM tree t
        JOIN edges e ON (e.mission,e.source)=(t.mission,t.oid) AND e.relation='base'
        JOIN contributions c ON (c.mission,c.oid)=(e.mission,e.dependent)
        WHERE c.kind<>'hypothesis'
      )
      UPDATE contributions c SET branch=t.branch FROM tree t
      WHERE (c.mission,c.oid)=(t.mission,t.oid) AND c.branch IS DISTINCT FROM t.branch;
    `)
  }

  async down() {
    // Preserve derived branch history and never reactivate expired leases.
    this.schema.raw(`
      CREATE OR REPLACE VIEW research_intents AS ${history} AND a.outcome='active'
        AND a.expires_at>statement_timestamp();
      DROP VIEW IF EXISTS research_history;
    `)
    this.triggers('ENABLE')
  }
}
