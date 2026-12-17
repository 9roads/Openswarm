import { BaseSchema } from '@adonisjs/lucid/schema'

export default class extends BaseSchema {
  // Commit each page separately, after the queue trigger has gone live.
  static disableTransactions = true

  async up() {
    this.defer(async (db) => {
      let mission = ''
      let oid = ''
      while (true) {
        const { rows } = await db.rawQuery(
          `
          WITH page AS (
            SELECT mission,oid FROM contributions
            WHERE (mission,oid)>(?,?) AND visible AND kind<>'seed'
            ORDER BY mission,oid LIMIT 500 FOR SHARE
          ), queued AS (
            INSERT INTO contribution_embeddings (mission,oid)
              SELECT mission,oid FROM page ON CONFLICT DO NOTHING
          )
          SELECT mission,oid FROM page ORDER BY mission DESC,oid DESC LIMIT 1
        `,
          [mission, oid]
        )
        if (!rows.length) break
        mission = rows[0].mission
        oid = rows[0].oid
      }
    })
  }

  async down() {
    // The table migration owns the queue, including rows added concurrently.
  }
}
