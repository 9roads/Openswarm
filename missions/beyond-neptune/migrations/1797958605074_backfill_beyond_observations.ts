import { BaseSchema } from '@adonisjs/lucid/schema'

export default class extends BaseSchema {
  async up() {
    this.defer(async (db) => {
      const mission = 'beyond-neptune'
      const row = await db.from('missions').where({ slug: mission }).forUpdate().first()
      if (!row) return
      await db.from('beyond_nights').where({ mission }).delete()
      let after = ''
      let amount = 0
      let nights = 0
      while (true) {
        const {
          rows: [batch],
        } = await db.rawQuery(
          `
          WITH page AS MATERIALIZED (
            SELECT oid FROM beyond_reports WHERE mission=:mission AND oid>:after ORDER BY oid LIMIT 2000
          ), eligible AS (
            SELECT p.oid,coalesce(d.days,'{}') AS days,coalesce(p.status='Refuted',false) AS failed
            FROM page JOIN beyond_public p ON p.oid=page.oid AND p.mission=:mission
            LEFT JOIN beyond_observing_days d ON d.mission=p.mission AND d.oid=p.oid
            WHERE d.oid IS NOT NULL OR p.status='Refuted'
          ), updated AS (
            UPDATE beyond_reports r SET counted_days=e.days,
              credits=CASE WHEN e.failed AND NOT 'ruledOut'=ANY(r.credits)
                THEN array_append(r.credits,'ruledOut') ELSE r.credits END
            FROM eligible e WHERE r.mission=:mission AND r.oid=e.oid
            RETURNING e.failed,e.days
          ), nights AS (
            MERGE INTO beyond_nights n
            USING (
              SELECT day,count(*) AS reports FROM updated CROSS JOIN LATERAL unnest(days) AS day GROUP BY day
            ) c ON n.mission=:mission AND n.day=c.day
            WHEN MATCHED THEN UPDATE SET reports=n.reports+c.reports
            WHEN NOT MATCHED THEN INSERT (mission,day,reports) VALUES (:mission,c.day,c.reports)
            RETURNING merge_action() AS action
          )
          SELECT (SELECT max(oid) FROM page) AS last,
            (SELECT count(*)::int FROM nights WHERE action='INSERT') AS added,
            count(*) FILTER (WHERE failed)::int AS failures FROM updated
        `,
          { mission, after }
        )
        if (!batch.last) break
        after = batch.last
        amount += batch.failures
        nights += batch.added
      }
      await db
        .table('beyond_counts')
        .multiInsert([
          { mission, metric: 'ruledOut', amount },
          { mission, metric: 'nights', amount: nights },
        ])
        .onConflict(['mission', 'metric'])
        .merge(['amount'])
    })
  }

  async down() {
    this.defer(async (db) => {
      const mission = 'beyond-neptune'
      await db.from('missions').where({ slug: mission }).forUpdate().first()
      await db.from('beyond_nights').where({ mission }).delete()
      await db
        .from('beyond_counts')
        .where({ mission })
        .whereIn('metric', ['ruledOut', 'nights'])
        .delete()
      await db.rawQuery(
        `
        UPDATE beyond_reports SET counted_days='{}',credits=array_remove(credits,'ruledOut')
        WHERE mission=? AND (cardinality(counted_days)>0 OR 'ruledOut'=ANY(credits))
      `,
        [mission]
      )
    })
  }
}
