import type { ResearchChange, ReviewSelection, Trx } from '#types/swarm'

// All changes run under the mission lock, in the same transaction as the
// publication, moderation action or receipt replay. Reads still check access.
export default class BeyondReviewService {
  async reconsider(mission: string, change: ResearchChange, trx: Trx) {
    // Only a restore requests a full rebuild. Every other change stays
    // scoped to its dependents, regardless of the number of aliases.
    const changed =
      change === null
        ? null
        : {
            query: Array.isArray(change)
              ? trx.knexRawQuery('SELECT unnest(?::text[]) AS oid', [change])
              : trx.knexRawQuery('SELECT oid FROM contributions WHERE mission=? AND owner=?', [
                  mission,
                  change.owner,
                ]),
          }
    const affected = changed ? await this.#affected(mission, changed, trx) : null
    const inputs = changed ? this.#inputs(mission, changed, trx) : null
    await this.#repeats(mission, inputs, trx)
    await this.#completions(mission, affected, trx)
    await this.#findings(mission, inputs, trx)
    await this.#decide(mission, affected, trx)
    await this.#bodyCredits(mission, affected, trx)
    await this.#visits(mission, inputs, trx)
    await this.#nights(mission, inputs, trx)
    return affected
  }

  async #affected(mission: string, changed: NonNullable<ReviewSelection>, trx: Trx) {
    // A repeat changes a finding, a finding changes its claim, an identification
    // can challenge novelty. An ordinary position or size measurement has no
    // effect on unrelated aliases. Follow only declared dependencies from it.
    // The body step deduplicates simultaneous changes to known identifications.
    const query = trx.knexRawQuery(
      `WITH RECURSIVE affected(oid,body) AS (
        SELECT oid, NULL::text FROM (:changed) roots
        UNION
        SELECT k.oid,k.body FROM affected a CROSS JOIN LATERAL (
          SELECT coalesce(r.claim,r.repeat_of) AS oid, NULL::text AS body FROM beyond_reports r
          WHERE r.mission=:mission AND r.oid=a.oid AND coalesce(r.claim,r.repeat_of) IS NOT NULL
          UNION ALL
          SELECT r.oid,NULL FROM beyond_reports r WHERE r.mission=:mission
            AND (r.claim=a.oid OR r.repeat_of=a.oid OR r.evidence=a.oid OR r.resolves=a.oid)
          UNION ALL
          SELECT NULL,r.body FROM beyond_reports r
            WHERE r.mission=:mission AND r.oid=a.oid AND r.body IS NOT NULL
              AND r.identity='known' AND r.conclusion<>'position'
          UNION ALL
          SELECT r.oid,NULL FROM beyond_reports r WHERE r.mission=:mission AND r.body=a.body
            AND r.conclusion IN ('new-tno','planet-nine-candidate')
          UNION ALL
          SELECT dependent,NULL FROM beyond_dependencies WHERE mission=:mission AND source=a.oid
        ) k
      ) SELECT oid FROM affected WHERE oid IS NOT NULL`,
      { mission, changed: changed.query }
    )
    // Reuse small results for decisions and citation checks. Explicit sizes
    // let PostgreSQL choose indexed lookups. Keep larger graphs in SQL.
    const { rows }: { rows: { oid: string }[] } = await trx.rawQuery(
      'SELECT oid FROM (?) receipts LIMIT 257',
      [query]
    )
    if (rows.length > 256) return { query }
    return {
      query: trx.knexRawQuery('SELECT unnest(?::text[]) AS oid', [rows.map((row) => row.oid)]),
    }
  }

  // Exact repeats may target an opening, an input measurement or a finding.
  // Compute them once per changed target, never while paging through the journal.
  #inputs(mission: string, changed: NonNullable<ReviewSelection>, trx: Trx) {
    return {
      query: trx.knexRawQuery(
        `WITH touched AS MATERIALIZED (:changed)
         SELECT oid FROM touched
         UNION
         SELECT repeat_of FROM beyond_reports WHERE mission=:mission AND oid IN (SELECT oid FROM touched)
           AND repeat_of IS NOT NULL`,
        { mission, changed: changed.query }
      ),
    }
  }

  async #repeats(mission: string, inputs: ReviewSelection, trx: Trx) {
    await trx.rawQuery(
      `WITH touched AS MATERIALIZED (:ids), targets AS (
        SELECT oid FROM touched UNION
        SELECT source FROM edges WHERE mission=:mission AND relation='tests'
          AND dependent IN (SELECT oid FROM touched)
      ), votes AS (
        SELECT t.oid, p.kind, p.disputed, c.types @> ARRAY['algorithm'] AS algorithm,
          c.types @> ARRAY['observation'] AS observation, coalesce(bool_or(v.outcome='disagrees'),false) AS dissent,
          coalesce(bool_or(v.outcome='agrees'),false) AS repeated
        FROM targets t LEFT JOIN beyond_public p ON p.oid=t.oid AND p.mission=:mission
        LEFT JOIN contributions c ON (c.mission,c.oid)=(p.mission,p.oid)
        LEFT JOIN beyond_public v ON v.mission=:mission AND v.repeat_of=t.oid
          AND v.owner<>p.owner AND NOT v.disputed
        GROUP BY t.oid,p.kind,p.disputed,c.types
      ), totals AS (
        SELECT v.*,coalesce(NOT disputed AND NOT dissent AND algorithm,false) AS published_algorithm,
          coalesce(NOT disputed AND NOT dissent AND observation,false) AS published_observation,
          coalesce(NOT disputed AND NOT dissent AND kind='hypothesis',false) AS hypothesis,
          coalesce(NOT disputed AND NOT dissent AND repeated,false) AS reproduction
        FROM votes v
      ), testing AS (
        SELECT v.*,v.hypothesis AND EXISTS (
          SELECT 1 FROM edges e JOIN beyond_public t ON (t.mission,t.oid)=(e.mission,e.dependent)
          WHERE e.mission=:mission AND e.source=v.oid AND e.relation='tests' AND e.tested_at IS NOT NULL
        ) AS tested
        FROM totals v
      ), changed AS (
        SELECT v.*,r.counted_algorithm,r.counted_hypothesis,r.counted_reproduction,
          r.counted_observation,r.counted_tested
        FROM testing v JOIN beyond_reports r ON r.mission=:mission AND r.oid=v.oid
        WHERE (r.dissent,r.repeated,r.counted_algorithm,r.counted_hypothesis,r.counted_reproduction,
          r.counted_observation,r.counted_tested)
          IS DISTINCT FROM (v.dissent,v.repeated,v.published_algorithm,v.hypothesis,v.reproduction,
            v.published_observation,v.tested)
      ), updated AS (
        UPDATE beyond_reports r SET dissent=v.dissent,repeated=v.repeated,
          counted_algorithm=v.published_algorithm,counted_hypothesis=v.hypothesis,counted_reproduction=v.reproduction,
          counted_observation=v.published_observation,counted_tested=v.tested
        FROM changed v WHERE r.mission=:mission AND r.oid=v.oid
        RETURNING v.published_observation::int-v.counted_observation::int AS observations,
          v.tested::int-v.counted_tested::int AS tested,
          v.published_algorithm::int-v.counted_algorithm::int AS algorithms,
          v.hypothesis::int-v.counted_hypothesis::int AS ideas,
          v.reproduction::int-v.counted_reproduction::int AS results
      ), delta(metric,n) AS (
        SELECT 'observations',sum(observations) FROM updated UNION ALL
        SELECT 'tested',sum(tested) FROM updated UNION ALL
        SELECT 'algorithms',sum(algorithms) FROM updated UNION ALL
        SELECT 'hypotheses',sum(ideas) FROM updated UNION ALL
        SELECT 'reproductions',sum(results) FROM updated
      )
      INSERT INTO beyond_counts(mission,metric,amount) SELECT :mission,metric,n FROM delta WHERE n<>0
      ON CONFLICT (mission,metric) DO UPDATE SET amount=beyond_counts.amount+excluded.amount`,
      {
        mission,
        ids:
          inputs?.query ??
          trx.knexRawQuery('SELECT oid FROM beyond_reports WHERE mission=?', [mission]),
      }
    )
  }

  // A repeat becomes private when its source does. The affected set includes
  // both, even when they were published by different investigators.
  async #completions(mission: string, affected: ReviewSelection, trx: Trx) {
    await trx.rawQuery(
      `WITH eligible AS MATERIALIZED (
        SELECT r.oid, EXISTS (
          SELECT 1 FROM beyond_completions c WHERE (c.mission,c.oid)=(r.mission,r.oid)
        ) AS completed
        FROM beyond_reports r
        WHERE r.mission=:mission AND r.oid IN (:ids)
      ), changed AS (
        UPDATE beyond_reports r SET counted_completion=i.completed
        FROM eligible i WHERE r.mission=:mission AND r.oid=i.oid
          AND r.counted_completion<>i.completed
        RETURNING CASE WHEN i.completed THEN 1 ELSE -1 END AS delta
      )
      INSERT INTO beyond_counts(mission,metric,amount)
      SELECT :mission,'completed',sum(delta) FROM changed HAVING sum(delta)<>0
      ON CONFLICT (mission,metric) DO UPDATE SET amount=beyond_counts.amount+excluded.amount`,
      {
        mission,
        ids:
          affected?.query ??
          trx.knexRawQuery('SELECT oid FROM beyond_reports WHERE mission=?', [mission]),
      }
    )
  }

  // Reindex just the finding or tests of the changed measurement. Reset the
  // flag for hidden rows too so rebuilding from receipts yields identical data.
  async #findings(mission: string, inputs: ReviewSelection, trx: Trx) {
    await trx.rawQuery(
      `WITH touched AS MATERIALIZED (:ids), flags AS (
        SELECT r.oid, f.oid IS NOT NULL AND e.oid IS NOT NULL AND
          (f.disputed OR f.dissent OR e.disputed OR e.dissent) AS contested
        FROM beyond_reports r
        LEFT JOIN beyond_public f ON (f.mission,f.oid)=(r.mission,r.oid)
        LEFT JOIN beyond_public e ON (e.mission,e.oid)=(r.mission,r.evidence)
        WHERE r.mission=:mission AND r.item IS NOT NULL AND r.oid IN (
          SELECT oid FROM touched
          UNION ALL
          SELECT oid FROM beyond_reports WHERE mission=:mission AND evidence IN (SELECT oid FROM touched)
        )
      )
      UPDATE beyond_reports r SET contested=f.contested FROM flags f
      WHERE r.mission=:mission AND r.oid=f.oid AND r.contested<>f.contested`,
      {
        mission,
        ids:
          inputs?.query ??
          trx.knexRawQuery('SELECT oid FROM beyond_reports WHERE mission=? AND item IS NOT NULL', [
            mission,
          ]),
      }
    )
  }

  async #decide(mission: string, affected: ReviewSelection, trx: Trx) {
    // Record a local verdict per claim. Propagation only needs to carry two
    // possible problems per dependent (unavailable and contested), even when
    // many upstream paths share measurements or other claims.
    await trx.rawQuery(
      `WITH RECURSIVE targets AS MATERIALIZED (
        SELECT r.oid,r.body,r.identity,r.conclusion,r.viable,r.requirements,r.category,r.survivors,r.credits
        FROM beyond_reports r WHERE r.mission=:mission AND r.category IS NOT NULL
          AND r.oid IN (:ids)
      ), findings AS MATERIALIZED (
        SELECT f.oid,f.claim,f.item,f.outcome,f.resolves,f.independent,f.contested,f.repeated
        FROM beyond_findings f JOIN targets c ON c.oid=f.claim
        WHERE f.mission=:mission
      ), active AS (
        SELECT f.* FROM findings f WHERE NOT EXISTS (
          SELECT 1 FROM findings x WHERE x.resolves=f.oid
            AND (x.outcome='supports' OR (x.outcome='rules-out' AND x.independent))
            AND x.repeated AND NOT x.contested)
      ), checks AS (
        SELECT claim,item,
          bool_or(contested OR outcome='challenges' OR (outcome='rules-out' AND NOT repeated))
            OR (bool_or(outcome='supports') AND bool_or(outcome='rules-out')) AS disputed,
          bool_or(outcome='rules-out' AND repeated AND independent AND NOT contested) AS refuted,
          bool_or(outcome='supports' AND repeated AND NOT contested) AS supported,
          bool_or(outcome='supports' AND repeated AND independent AND NOT contested) AS independent,
          bool_or(outcome='supports' AND NOT repeated) AS awaiting
        FROM active GROUP BY claim,item
      ), local AS MATERIALIZED (
        SELECT t.oid,t.body,t.identity,t.conclusion,t.category,t.survivors,t.viable,p.scope,p.oid IS NOT NULL AS eligible,
          coalesce(p.disputed OR p.dissent,false) OR coalesce(bool_or(k.disputed),false) AS disputed,
          coalesce(bool_or(k.refuted),false) AS refuted,
          t.viable AND count(*) FILTER(WHERE k.supported)=cardinality(t.requirements)
            AND coalesce(bool_or(k.independent),false) AS supported,
          coalesce(array_agg(k.item ORDER BY k.item) FILTER(WHERE k.disputed),'{}') AS conflicts,
          coalesce(array_agg(k.item ORDER BY k.item) FILTER(WHERE k.supported AND NOT k.disputed),'{}') AS passed,
          coalesce(array_agg(k.item ORDER BY k.item) FILTER(WHERE k.awaiting AND NOT k.supported),'{}') AS waiting,
          coalesce(array_agg(k.item ORDER BY k.item) FILTER(WHERE k.refuted AND NOT k.disputed),'{}') AS failed,
          coalesce(bool_or(k.independent OR (k.refuted AND NOT k.disputed)),false) AS independent_test
        FROM targets t LEFT JOIN beyond_public p ON p.oid=t.oid AND p.mission=:mission
        LEFT JOIN checks k ON k.claim=t.oid
        GROUP BY t.oid,t.body,t.identity,t.conclusion,t.viable,t.requirements,t.category,t.survivors,p.oid,p.disputed,p.dissent,p.scope
      ), needs AS MATERIALIZED (
        SELECT d.dependent,d.source FROM beyond_dependencies d JOIN targets t ON d.dependent=t.oid
        WHERE d.mission=:mission
      ), problems(oid, disputed) AS (
        SELECT n.dependent,coalesce(p.disputed OR p.dissent OR CASE WHEN l.oid IS NOT NULL
          THEN l.disputed OR l.refuted ELSE p.status IN ('Disputed','Refuted') END,false)
        FROM needs n LEFT JOIN beyond_public p ON p.oid=n.source AND p.mission=:mission
        LEFT JOIN local l ON l.oid=n.source
        WHERE p.oid IS NULL OR p.disputed OR p.dissent OR (p.category IS NOT NULL AND
          CASE WHEN l.oid IS NOT NULL THEN l.disputed OR l.refuted OR NOT l.supported
            ELSE p.status IS DISTINCT FROM 'Supported' END)
        UNION
        SELECT n.dependent,i.disputed FROM problems i JOIN needs n ON i.oid=n.source
      ), upstream AS (
        SELECT oid,bool_or(disputed) AS disputed FROM problems GROUP BY oid
      ), reviewed AS MATERIALIZED (
        SELECT l.*,u.oid IS NOT NULL AS blocked,
          CASE WHEN l.disputed OR u.disputed THEN 'Disputed'
            WHEN u.oid IS NOT NULL THEN 'Investigating'
            WHEN l.refuted THEN 'Refuted'
            WHEN l.supported THEN 'Supported' ELSE 'Investigating' END AS preliminary
        FROM local l LEFT JOIN upstream u ON u.oid=l.oid
      ), known_bodies AS (
        -- A supported recovery can be outside the set changed by this publication.
        SELECT body FROM reviewed WHERE eligible AND identity='known' AND conclusion<>'position'
          AND preliminary='Supported'
        UNION
        SELECT r.body FROM beyond_claims r WHERE r.mission=:mission AND r.identity='known'
          AND r.conclusion<>'position' AND r.status='Supported'
          AND r.body IN (SELECT body FROM reviewed WHERE conclusion IN ('new-tno','planet-nine-candidate'))
          AND NOT EXISTS (SELECT 1 FROM targets t WHERE t.oid=r.oid)
      ), identified AS MATERIALIZED (
        SELECT l.*,k.body IS NOT NULL AS known FROM reviewed l
        LEFT JOIN known_bodies k ON l.body=k.body AND l.conclusion IN ('new-tno','planet-nine-candidate')
      ), challenged(oid) AS (
        SELECT oid FROM identified WHERE known
          AND preliminary<>'Refuted'
        UNION
        SELECT n.dependent FROM challenged c JOIN needs n ON n.source=c.oid
      ), decisions AS MATERIALIZED (
        SELECT i.*,i.blocked OR (c.oid IS NOT NULL AND i.conclusion NOT IN
          ('new-tno','planet-nine-candidate')) AS held,
          CASE WHEN c.oid IS NOT NULL THEN 'Disputed' ELSE i.preliminary END AS verdict
        FROM identified i LEFT JOIN challenged c ON c.oid=i.oid
      ), projected AS (
        -- Keep a body credit until its winner is chosen below. Do not remove
        -- and re-grant the same credit on every repeat or unrelated update.
        SELECT i.*,CASE WHEN t.credits && ARRAY['icy','dwarf'] THEN t.credits
          WHEN NOT i.eligible THEN '{}'::text[] ELSE array_remove(ARRAY[
            CASE WHEN i.category='moving-object' AND NOT i.viable AND i.verdict='Investigating' THEN 'unresolved' END,
            CASE WHEN i.conclusion='planet-nine-candidate' AND i.identity<>'known' AND NOT i.known AND NOT i.held THEN
              CASE i.verdict WHEN 'Supported' THEN 'candidate' WHEN 'Investigating' THEN 'pending' END END,
            CASE WHEN i.scope='planet-nine' AND i.category='orbital-hypothesis' AND i.verdict='Supported' THEN 'orbits' END,
            CASE WHEN i.scope='planet-nine' AND i.category='search-limit' THEN 'searches' END,
            CASE WHEN i.scope='planet-nine' AND i.category='search-limit' AND i.verdict='Supported' THEN 'limits' END,
            CASE WHEN i.scope='planet-nine' AND i.category='search-limit' AND i.survivors>0
              AND i.verdict IN ('Supported','Investigating') THEN 'survivors' END
          ],NULL) END || CASE WHEN i.eligible AND i.verdict='Refuted'
            THEN ARRAY['ruledOut'] ELSE '{}'::text[] END AS metrics FROM decisions i JOIN targets t ON i.oid=t.oid
      ), updated AS (
        UPDATE beyond_reports r SET conflicts=i.conflicts,passed=i.passed,waiting=i.waiting,
          refuted=i.failed,independent_test=i.independent_test,blocked=i.held,identified=i.known,
          status=i.verdict,credits=i.metrics
        FROM projected i WHERE r.mission=:mission AND r.oid=i.oid AND
          (r.conflicts,r.passed,r.waiting,r.refuted,r.independent_test,r.blocked,r.identified,r.status,r.credits)
          IS DISTINCT FROM
          (i.conflicts,i.passed,i.waiting,i.failed,i.independent_test,i.held,i.known,i.verdict,i.metrics)
        RETURNING r.oid,r.credits
      ), changes AS (
        -- Compare the previous public credits with the new ones. The old
        -- visibility may already have changed in this transaction.
        SELECT unnest(credits) AS metric,-1 AS delta FROM targets WHERE oid IN (SELECT oid FROM updated)
        UNION ALL
        SELECT unnest(credits),1 FROM updated
      )
      INSERT INTO beyond_counts(mission,metric,amount)
      SELECT :mission,metric,sum(delta) FROM changes GROUP BY metric HAVING sum(delta)<>0
      ON CONFLICT (mission,metric) DO UPDATE SET amount=beyond_counts.amount+excluded.amount`,
      {
        mission,
        ids:
          affected?.query ??
          trx.knexRawQuery(
            'SELECT oid FROM beyond_reports WHERE mission=? AND category IS NOT NULL',
            [mission]
          ),
      }
    )
  }

  // Only a supported body earns an icy/dwarf credit. Each affected body
  // needs two indexed lookups, for its previous holder and its first eligible
  // receipt. Transferring credit never requires re-reviewing the other aliases.
  async #bodyCredits(mission: string, affected: ReviewSelection, trx: Trx) {
    await trx.rawQuery(
      `WITH bodies AS (
        SELECT DISTINCT body,conclusion,CASE conclusion WHEN 'new-tno' THEN 'icy' ELSE 'dwarf' END AS metric
        FROM beyond_reports WHERE mission=:mission AND body IS NOT NULL
          AND conclusion IN ('new-tno','dwarf-candidate') AND oid IN (:ids)
      ), winners AS MATERIALIZED (
        SELECT b.*,(
          SELECT r.oid FROM beyond_claims r WHERE r.mission=:mission AND r.body=b.body
            AND r.conclusion=b.conclusion AND r.status='Supported'
            AND (r.conclusion='dwarf-candidate' OR (r.identity='none' AND NOT r.identified))
          ORDER BY r.oid LIMIT 1
        ) AS winner FROM bodies b
      ), revoked AS (
        UPDATE beyond_reports r SET credits=array_remove(r.credits,w.metric)
        FROM winners w WHERE r.mission=:mission AND r.body=w.body AND r.conclusion=w.conclusion
          AND cardinality(r.credits)>0 AND w.metric=ANY(r.credits) AND r.oid IS DISTINCT FROM w.winner
        RETURNING w.metric
      ), granted AS (
        UPDATE beyond_reports r SET credits=array_append(r.credits,w.metric)
        FROM winners w WHERE r.mission=:mission AND r.oid=w.winner AND NOT w.metric=ANY(r.credits)
        RETURNING w.metric
      ), changes AS (
        SELECT metric,-1 AS delta FROM revoked UNION ALL SELECT metric,1 FROM granted
      )
      INSERT INTO beyond_counts(mission,metric,amount)
      SELECT :mission,metric,sum(delta) FROM changes GROUP BY metric HAVING sum(delta)<>0
      ON CONFLICT (mission,metric) DO UPDATE SET amount=beyond_counts.amount+excluded.amount`,
      {
        mission,
        ids:
          affected?.query ??
          trx.knexRawQuery('SELECT oid FROM beyond_reports WHERE mission=?', [mission]),
      }
    )
  }

  // Each eligible report contributes at most once to a UTC date. Only
  // remove a night when the last report covering it leaves the public set.
  async #nights(mission: string, inputs: ReviewSelection, trx: Trx) {
    await trx.rawQuery(
      `WITH targets AS MATERIALIZED (
        SELECT r.oid,r.counted_days AS previous,coalesce(d.days,'{}') AS current_days
        FROM beyond_reports r
        LEFT JOIN beyond_observing_days d ON (d.mission,d.oid)=(r.mission,r.oid)
        WHERE r.mission=:mission AND r.oid IN (:ids) AND cardinality(r.exposures)>0
      ), updated AS (
        UPDATE beyond_reports r SET counted_days=t.current_days
        FROM targets t WHERE r.mission=:mission AND r.oid=t.oid AND t.previous<>t.current_days
        RETURNING t.previous,t.current_days
      ), changes AS (
        SELECT unnest(previous) AS day,-1 AS delta FROM updated
        UNION ALL SELECT unnest(current_days),1 FROM updated
      ), adjusted AS (
        MERGE INTO beyond_nights n
        USING (SELECT day,sum(delta) AS amount FROM changes GROUP BY day HAVING sum(delta)<>0) c
        ON n.mission=:mission AND n.day=c.day
        WHEN MATCHED AND n.reports+c.amount=0 THEN DELETE
        WHEN MATCHED THEN UPDATE SET reports=n.reports+c.amount
        WHEN NOT MATCHED THEN INSERT (mission,day,reports) VALUES (:mission,c.day,c.amount)
        RETURNING merge_action() AS action
      ), delta AS (
        SELECT count(*) FILTER (WHERE action='INSERT') - count(*) FILTER (WHERE action='DELETE') AS n
        FROM adjusted
      )
      INSERT INTO beyond_counts(mission,metric,amount) SELECT :mission,'nights',n FROM delta WHERE n<>0
      ON CONFLICT (mission,metric) DO UPDATE SET amount=beyond_counts.amount+excluded.amount`,
      {
        mission,
        ids:
          inputs?.query ??
          trx.knexRawQuery('SELECT oid FROM beyond_reports WHERE mission=?', [mission]),
      }
    )
  }

  async #visits(mission: string, changed: ReviewSelection, trx: Trx) {
    if (!changed) {
      await trx.from('beyond_visits').where({ mission }).delete()
      await trx.rawQuery(
        `WITH restored AS (
           INSERT INTO beyond_visits
           SELECT DISTINCT mission,unnest(exposures) FROM beyond_public
           WHERE mission=? AND NOT disputed AND NOT dissent RETURNING 1
         )
         INSERT INTO beyond_counts(mission,metric,amount) SELECT ?,'visits',count(*) FROM restored
         ON CONFLICT (mission,metric) DO UPDATE SET amount=excluded.amount`,
        [mission, mission]
      )
      return
    }
    await trx.rawQuery(
      `WITH touched AS MATERIALIZED (
        SELECT DISTINCT unnest(exposures) AS exposure FROM beyond_reports
        WHERE mission=:mission AND oid IN (:changed)
      ), live AS MATERIALIZED (
        SELECT exposure FROM touched t WHERE EXISTS (
          SELECT 1 FROM beyond_public p WHERE p.mission=:mission AND NOT p.disputed AND NOT p.dissent
            AND p.exposures @> ARRAY[t.exposure])
      ), cleared AS (
        DELETE FROM beyond_visits v USING touched t WHERE v.mission=:mission
          AND v.exposure=t.exposure AND NOT EXISTS (SELECT 1 FROM live WHERE exposure=t.exposure)
        RETURNING 1
      ), added AS (
        INSERT INTO beyond_visits SELECT :mission,exposure FROM live ON CONFLICT DO NOTHING RETURNING 1
      ), delta AS (
        SELECT (SELECT count(*) FROM added)-(SELECT count(*) FROM cleared) AS n
      )
      INSERT INTO beyond_counts(mission,metric,amount) SELECT :mission,'visits',n FROM delta WHERE n<>0
      ON CONFLICT (mission,metric) DO UPDATE SET amount=beyond_counts.amount+excluded.amount`,
      { mission, changed: changed.query }
    )
  }
}
