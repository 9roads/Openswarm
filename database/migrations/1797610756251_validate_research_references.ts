import { BaseSchema } from '@adonisjs/lucid/schema'

const indexes = [
  'publication_transfer',
  'staging_expiry',
  'owner_artifact_identity',
  'research_questions',
  'research_results',
  'research_conflicts',
  'research_parents',
  'research_tests',
  'research_branch',
]

// New fields start null. Enforce new references immediately in the schema
// migrations, then scan existing rows after those exclusive locks are gone.
export default class extends BaseSchema {
  static disableTransactions = true

  async up() {
    this.defer(async (db) => {
      await db.rawQuery(
        'ALTER TABLE contributions VALIDATE CONSTRAINT contributions_mission_branch_foreign'
      )
      await db.rawQuery(
        'ALTER TABLE publications VALIDATE CONSTRAINT publications_mission_transfer_owner_foreign'
      )
      await db.rawQuery(
        'CREATE INDEX CONCURRENTLY IF NOT EXISTS research_branch ON contributions(mission,branch) WHERE branch IS NOT NULL'
      )
      await db.rawQuery(
        "CREATE INDEX CONCURRENTLY IF NOT EXISTS research_tests ON edges(mission,source,dependent) WHERE relation='tests'"
      )
      await db.rawQuery(
        "CREATE INDEX CONCURRENTLY IF NOT EXISTS research_parents ON edges(mission,dependent,source) WHERE relation='base'"
      )
      await db.rawQuery(
        "CREATE INDEX CONCURRENTLY IF NOT EXISTS research_questions ON contributions(mission,oid) WHERE visible AND kind='hypothesis'"
      )
      await db.rawQuery(
        'CREATE INDEX CONCURRENTLY IF NOT EXISTS research_conflicts ON contributions(mission,created_at DESC,oid) WHERE visible AND disputed'
      )
      await db.rawQuery(
        "CREATE INDEX CONCURRENTLY IF NOT EXISTS research_results ON contributions(mission,created_at DESC,oid) WHERE visible AND kind IN ('result','failure','correction')"
      )
      await db.rawQuery(
        'CREATE INDEX CONCURRENTLY IF NOT EXISTS owner_artifact_identity ON artifacts(mission,owner,sha256,size,state)'
      )
      await db.rawQuery(
        'CREATE INDEX CONCURRENTLY IF NOT EXISTS staging_expiry ON artifacts(mission,upload_until) WHERE upload_until IS NOT NULL'
      )
      await db.rawQuery(
        'CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS publication_transfer ON publications(mission,transfer) WHERE transfer IS NOT NULL'
      )
      // A killed concurrent build can leave a named but unusable index.
      const { rows } = await db.rawQuery(
        `
        SELECT name FROM unnest(?::text[]) expected(name)
        LEFT JOIN pg_index i ON i.indexrelid=to_regclass(expected.name)
        WHERE i.indisvalid IS NOT TRUE`,
        [indexes]
      )
      if (rows.length)
        throw new Error(
          'Review invalid research indexes before retrying: ' +
            rows.map((r: { name: string }) => r.name).join(', ')
        )
    })
  }
  async down() {
    this.defer(async (db) => {
      for (const name of indexes) {
        await db.rawQuery('DROP INDEX CONCURRENTLY IF EXISTS ' + name)
      }
    })
  }
}
