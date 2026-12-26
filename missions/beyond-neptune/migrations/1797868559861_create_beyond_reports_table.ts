import { BaseSchema } from '@adonisjs/lucid/schema'

export default class extends BaseSchema {
  async up() {
    // All pointers refer to immutable receipts. Status and eligibility come from
    // the current contribution and owner, never from a cached vote count.
    this.schema.raw(`
      CREATE TABLE beyond_reports (
        mission text NOT NULL, oid text NOT NULL,
        claim text, evidence text, resolves text, repeat_of text,
        category text, conclusion text, subject text, body text, identity text,
        version integer NOT NULL, requirements text[] NOT NULL,
        item text, outcome text, independent boolean NOT NULL, viable boolean NOT NULL,
        exposures text[] NOT NULL, survivors bigint,
        content_key text NOT NULL, document tsvector,
        conflicts text[] NOT NULL DEFAULT '{}', passed text[] NOT NULL DEFAULT '{}',
        waiting text[] NOT NULL DEFAULT '{}', independent_test boolean NOT NULL DEFAULT false,
        blocked boolean NOT NULL DEFAULT false, identified boolean NOT NULL DEFAULT false,
        status text, correction_at timestamptz, credits text[] NOT NULL DEFAULT '{}',
        dissent boolean NOT NULL DEFAULT false, repeated boolean NOT NULL DEFAULT false,
        contested boolean NOT NULL DEFAULT false, refuted text[] NOT NULL DEFAULT '{}',
        finding_at timestamptz,
        PRIMARY KEY (mission,oid),
        FOREIGN KEY (mission,oid) REFERENCES contributions ON DELETE CASCADE,
        FOREIGN KEY (mission,claim) REFERENCES contributions ON DELETE CASCADE,
        FOREIGN KEY (mission,evidence) REFERENCES contributions ON DELETE CASCADE,
        FOREIGN KEY (mission,resolves) REFERENCES contributions ON DELETE CASCADE,
        FOREIGN KEY (mission,repeat_of) REFERENCES contributions ON DELETE CASCADE
      );
      CREATE TABLE beyond_counts (
        mission text NOT NULL REFERENCES missions ON DELETE CASCADE,
        metric text NOT NULL, amount bigint NOT NULL, PRIMARY KEY (mission,metric)
      );
      CREATE INDEX beyond_corrections ON beyond_reports(mission,correction_at DESC,oid)
        WHERE correction_at IS NOT NULL;
      CREATE INDEX beyond_open ON beyond_reports(mission,oid)
        WHERE status IN ('Investigating','Disputed') AND category IS NOT NULL;
      CREATE INDEX beyond_claim_items ON beyond_reports(mission,claim,item) WHERE claim IS NOT NULL;
      CREATE INDEX beyond_repeats ON beyond_reports(mission,repeat_of) WHERE repeat_of IS NOT NULL;
      CREATE INDEX beyond_bodies ON beyond_reports(mission,body) WHERE body IS NOT NULL;
      CREATE INDEX beyond_types ON beyond_reports(mission,category,oid) WHERE category IS NOT NULL;
      CREATE INDEX beyond_search ON beyond_reports USING gin(document);
      CREATE INDEX beyond_contents ON beyond_reports(mission,content_key);
      CREATE INDEX beyond_evidence ON beyond_reports(mission,evidence) WHERE evidence IS NOT NULL;
      CREATE INDEX beyond_resolutions ON beyond_reports(mission,resolves) WHERE resolves IS NOT NULL;
      CREATE INDEX beyond_exposures ON beyond_reports USING gin(exposures);
      CREATE TABLE beyond_visits (
        mission text NOT NULL REFERENCES missions ON DELETE CASCADE,
        exposure text NOT NULL, PRIMARY KEY (mission,exposure)
      );
      CREATE TABLE beyond_dependencies (
        mission text NOT NULL, dependent text NOT NULL, source text NOT NULL,
        PRIMARY KEY (mission,dependent,source),
        FOREIGN KEY (mission,dependent) REFERENCES beyond_reports ON DELETE CASCADE,
        FOREIGN KEY (mission,source) REFERENCES contributions ON DELETE CASCADE
      );
      CREATE INDEX beyond_dependents ON beyond_dependencies(mission,source);

      CREATE VIEW beyond_public AS
        SELECT r.*,c.owner,c.kind,c.scope,c.disputed,c.created_at,o.handle
        FROM beyond_reports r
        JOIN contributions c ON (c.mission,c.oid)=(r.mission,r.oid) AND c.visible
        JOIN owners o ON o.id=c.owner AND NOT o.suspended
        WHERE NOT EXISTS (SELECT 1 FROM mission_suspensions s
          WHERE (s.mission,s.owner)=(r.mission,c.owner))
          AND (r.repeat_of IS NULL OR EXISTS (
            SELECT 1 FROM contributions parent JOIN owners author ON author.id=parent.owner
            WHERE (parent.mission,parent.oid)=(r.mission,r.repeat_of) AND parent.visible
              AND NOT author.suspended AND NOT EXISTS (
                SELECT 1 FROM mission_suspensions s
                WHERE (s.mission,s.owner)=(r.mission,parent.owner))));

      -- Reads use the current indexed decision. The mission updates affected
      -- decisions after changes to measurements, dependencies or eligibility.
      CREATE VIEW beyond_claims AS
        SELECT * FROM beyond_public WHERE category IS NOT NULL;

      -- Version the mutable parts of each public fact. This makes a new
      -- disagreement or the loss of a source visible before any editor runs.
      CREATE VIEW beyond_editorial AS
        SELECT r.mission,r.oid,r.scope,r.kind,r.created_at,r.item,r.outcome,r.independent,r.content_key,
          k.status,k.category,k.conclusion,k.passed,k.waiting,k.requirements,k.independent_test,
          coalesce(v.agrees,false) AS agrees,coalesce(v.disagrees,false) AS disagrees,
          json_build_array(k.status,k.passed,k.waiting,k.independent_test,
            coalesce(v.agrees,false),coalesce(v.disagrees,false))::text AS state
        FROM beyond_public r
        LEFT JOIN beyond_public p ON (p.mission,p.oid)=(r.mission,r.repeat_of)
        LEFT JOIN beyond_claims k ON (k.mission,k.oid)=(r.mission,coalesce(r.claim,p.claim))
        CROSS JOIN LATERAL (
          SELECT bool_or(v.outcome='agrees') AS agrees,bool_or(v.outcome='disagrees') AS disagrees
          FROM beyond_public v
          WHERE (v.mission,v.repeat_of)=(r.mission,coalesce(r.repeat_of,r.oid))
            AND v.owner<>coalesce(p.owner,r.owner) AND NOT v.disputed
        ) v
        WHERE NOT r.disputed AND (r.repeat_of IS NULL OR (p.oid IS NOT NULL AND NOT p.disputed))
          AND (coalesce(r.claim,p.claim) IS NULL OR
            (k.status NOT IN ('Disputed','Refuted') AND NOT k.blocked))
          AND NOT EXISTS (
            SELECT 1 FROM edges e JOIN contributions s ON (s.mission,s.oid)=(e.mission,e.source)
            LEFT JOIN beyond_public a ON (a.mission,a.oid)=(s.mission,s.oid)
            WHERE (e.mission,e.dependent)=(r.mission,r.oid)
              AND (NOT s.visible OR a.oid IS NULL
                OR (s.disputed AND e.relation IN ('tests','uses_data','verifies')))
          );

      -- Test visibility while walking the ordered findings, not by joining all
      -- eligible reports in this mission to a small page of measurements.
      CREATE VIEW beyond_findings AS
        SELECT f.* FROM beyond_public f
        JOIN LATERAL (
          SELECT 1 FROM beyond_public e
          WHERE (e.mission,e.oid)=(f.mission,f.evidence) LIMIT 1
        ) evidence ON TRUE
        WHERE f.item IS NOT NULL;

      CREATE INDEX beyond_finding_order ON beyond_reports(mission,claim,contested DESC,finding_at DESC,oid)
        WHERE item IS NOT NULL;
      CREATE INDEX beyond_credits ON beyond_reports USING gin(credits) WHERE category IS NOT NULL;
      CREATE INDEX beyond_supported ON beyond_reports(mission,body,conclusion,oid)
        WHERE status='Supported' AND body IS NOT NULL;
      CREATE INDEX beyond_credited ON beyond_reports(mission,body,conclusion)
        WHERE cardinality(credits)>0 AND body IS NOT NULL;
      CREATE INDEX beyond_novelty ON beyond_reports(mission,body)
        WHERE conclusion IN ('new-tno','planet-nine-candidate');
      CREATE INDEX beyond_recent_findings ON beyond_reports(mission,claim,finding_at DESC,oid)
        WHERE item IS NOT NULL;
    `)
  }

  async down() {
    this.schema.raw(`
      DROP VIEW beyond_editorial,beyond_claims,beyond_findings,beyond_public;
      DROP TABLE beyond_counts,beyond_visits,beyond_dependencies,beyond_reports
    `)
  }
}
