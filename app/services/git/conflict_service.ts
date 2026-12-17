import db from '@adonisjs/lucid/services/db'
import logger from '@adonisjs/core/services/logger'
import type { Trx } from '#types/swarm'
import type Mission from '#models/mission'

export default class ConflictService {
  // An audit can discover a lost ref long after a successful publication.
  // Retain the original signed-in owner's receipt for operator recovery.
  async hold(m: Mission, ref: string, observed: string | null, expected: string) {
    const mission = m.slug
    await db.transaction(async (trx) => {
      await m.lock(trx)
      await this.record(mission, ref, observed, expected, 'published_ref_mismatch', trx)
      if (ref === 'refs/heads/main') {
        await m.disable(trx)
        return
      }
      const [row] = await trx
        .from('publications')
        .where({ mission, ref, oid: expected, state: 'published' })
        .update({ state: 'held', error: 'ref_conflict' })
        .returning('id')
      if (!row) return
      await trx.from('contributions').where({ mission, push: row.id }).update({ visible: false })
      await m.emit(trx, 'conflict', row.id)
    })
  }

  async record(
    mission: string,
    ref: string,
    observed: string | null,
    expected: string | null,
    reason: string,
    trx?: Trx
  ) {
    await this.recordMany(mission, [{ ref, observed, expected, reason }], trx)
  }

  async recordMany(
    mission: string,
    conflicts: { ref: string; observed: string | null; expected: string | null; reason: string }[],
    trx?: Trx
  ) {
    if (!conflicts.length) return
    const unique = new Map(conflicts.map((c) => [c.ref, c]))
    const rows = [...unique.values()].map(({ ref, ...problem }) => ({
      mission,
      ref_name: ref,
      ...problem,
    }))
    logger.error({ mission, conflicts: rows }, 'Git and receipt mismatch requires review')
    await (trx ?? db)
      .table('git_conflicts')
      .multiInsert(rows)
      .onConflict(['mission', 'ref_name'])
      .merge(['observed', 'expected', 'reason', 'last_seen'])
  }
}
