import { BaseSchema } from '@adonisjs/lucid/schema'
import BeyondReviewService from '../beyond_review_service.js'

const mission = 'beyond-neptune'
const original = ['M1', 'M2', 'M3', 'M4', 'M5', 'M6', 'M7', 'M8']
const additional = ['M9', 'M10', 'M11']

export default class extends BaseSchema {
  async up() {
    this.updateChecks(2)
  }

  async down() {
    this.updateChecks(1)
  }

  private updateChecks(version: 1 | 2) {
    this.defer(async (db) => {
      await db.transaction(async (trx) => {
        const row = await trx.from('missions').where({ slug: mission }).forUpdate().first()
        if (!row) return
        if (
          version === 1 &&
          (await trx.from('beyond_reports').where({ mission }).whereIn('item', additional).first())
        ) {
          throw new Error('Planet Nine reports already use the extended checklist')
        }

        // Keep the original findings. Recompute the verdict, downstream claims
        // and headline counts under the same lock as publication.
        const review = new BeyondReviewService()
        let after = ''
        while (true) {
          const claims = await trx
            .from('beyond_reports')
            .select('oid')
            .where({ mission, conclusion: 'planet-nine-candidate' })
            .where('oid', '>', after)
            .orderBy('oid')
            .limit(200)
          if (!claims.length) break
          const ids = claims.map((r) => r.oid)
          await trx
            .from('beyond_reports')
            .where({ mission })
            .whereIn('oid', ids)
            .update({
              version,
              requirements: version === 1 ? original : [...original, ...additional],
            })
          await review.reconsider(mission, ids, trx)
          after = ids[ids.length - 1]
        }
      })
    })
  }
}
