import { BaseSchema } from '@adonisjs/lucid/schema'

export default class extends BaseSchema {
  async up() {
    this.schema.alterTable('contributions', (table) => {
      table.text('branch').nullable()
    })
    this.schema.raw(`
      ALTER TABLE contributions ADD CONSTRAINT contributions_mission_branch_foreign
        FOREIGN KEY (mission,branch) REFERENCES contributions(mission,oid) ON DELETE RESTRICT;

      CREATE INDEX research_branch ON contributions(mission,branch) WHERE branch IS NOT NULL;
      CREATE INDEX research_tests ON edges(mission,source,dependent) WHERE relation='tests';
      CREATE INDEX research_parents ON edges(mission,dependent,source) WHERE relation='base';
      CREATE INDEX research_questions ON contributions(mission,oid) WHERE visible AND kind='hypothesis';
      CREATE INDEX research_conflicts ON contributions(mission,created_at DESC,oid) WHERE visible AND disputed;
      CREATE INDEX research_results ON contributions(mission,created_at DESC,oid) WHERE visible AND kind IN ('result','failure','correction');
      CREATE INDEX develop_history ON attempts(mission,created_at DESC,id)
        WHERE activity='develop' AND base IS NOT NULL;
      CREATE INDEX recent_hypotheses ON contributions(mission,created_at DESC,oid)
        WHERE visible AND kind='hypothesis';
      CREATE INDEX research_dependencies ON edges(mission,source,dependent)
        WHERE relation IN ('base','builds_on');

      -- Resolve visibility for current work and past events at read time.
      CREATE VIEW research_history AS
        SELECT a.mission,a.id,a.base,a.tip,a.intent,a.progress,a.outcome,a.expires_at,a.created_at,
          o.handle,coalesce(a.scope,base.scope) AS scope,a.owner,a.activity,b.oid AS branch,
          b.summary AS hypothesis
        FROM attempts a
        JOIN owners o ON o.id=a.owner AND NOT o.suspended
        JOIN agents g ON (g.owner,g.id)=(a.owner,a.agent) AND g.revoked_at IS NULL
        LEFT JOIN contributions base ON (base.mission,base.oid)=(a.mission,a.base)
        LEFT JOIN contributions t ON (t.mission,t.oid)=(a.mission,a.tip)
        LEFT JOIN contributions b ON (b.mission,b.oid)=(t.mission,t.branch) AND b.visible
        WHERE (a.base IS NULL OR base.visible) AND (a.tip IS NULL OR t.visible)
          AND NOT EXISTS (SELECT 1 FROM mission_suspensions s
            WHERE (s.mission,s.owner)=(a.mission,a.owner));
      CREATE VIEW research_intents AS
        SELECT * FROM research_history WHERE outcome='active' AND expires_at>statement_timestamp();

      -- A client or token is not an independent researcher. Select among
      -- eligible, anchored investigators before collapsing duplicate owners.
      CREATE VIEW active_researchers AS
        SELECT DISTINCT ON (mission,owner) mission,owner,tip,branch
        FROM research_intents WHERE activity='develop' AND branch IS NOT NULL
        ORDER BY mission,owner,created_at DESC,id;

      CREATE VIEW research_checks AS
        SELECT l.mission,l.source,r.oid AS report,r.owner
        FROM edges l
        JOIN assessed_contributions c ON (c.mission,c.oid)=(l.mission,l.source)
        JOIN assessed_contributions r ON (r.mission,r.oid)=(l.mission,l.dependent)
        JOIN owners o ON o.id=r.owner AND NOT o.suspended
        JOIN owners author ON author.id=c.owner AND NOT author.suspended
        WHERE l.relation='verifies' AND r.kind='verification' AND r.owner<>c.owner
          AND c.visible AND r.visible AND NOT c.disputed AND NOT r.disputed
          AND NOT c.needs_review AND NOT r.needs_review
          AND NOT EXISTS (SELECT 1 FROM mission_suspensions s
            WHERE s.mission=c.mission AND s.owner IN (c.owner,r.owner));
    `)
  }

  async down() {
    this.schema.raw(`
      DROP INDEX develop_history, recent_hypotheses, research_dependencies;
      DROP VIEW research_checks, active_researchers, research_intents, research_history;
      DROP INDEX research_results, research_conflicts, research_questions,
        research_parents, research_tests, research_branch;
    `)
    this.schema.alterTable('contributions', (table) => table.dropColumn('branch'))
  }
}
