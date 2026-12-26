import db from '@adonisjs/lucid/services/db'
import logger from '@adonisjs/core/services/logger'
import type { Trx } from '#types/swarm'
import type Mission from '#models/mission'

export default class ConflictService {
  // An audit can discover a lost ref long after a successful publication.
  // Retain the original signed-in owner's receipt for operator recovery.
  async hold(
    m: Mission,
    mismatches: { ref: string; observed: string | null; expected: string | null }[]
  ) {
    if (!mismatches.length) return
    const mission = m.slug
    await db.transaction(async (trx) => {
      await m.lock(trx)
      await this.recordMany(
        mission,
        mismatches.map((row) => ({ ...row, reason: 'published_ref_mismatch' })),
        trx
      )
      if (mismatches.some((row) => row.ref === 'refs/heads/main')) {
        await m.disable(trx)
        return
      }
      const held = await trx
        .from('publications')
        .where({ mission, state: 'published' })
        .whereIn(
          ['ref', 'oid'],
          mismatches.flatMap(({ ref, expected }) => (expected === null ? [] : [[ref, expected]]))
        )
        .update({ state: 'held', error: 'ref_conflict' })
        .returning(['id', 'oid'])
      if (!held.length) return
      await trx
        .from('contributions')
        .where({ mission })
        .whereIn(
          'push',
          held.map((row) => row.id)
        )
        .update({ visible: false })
      await m.reconsider(
        trx,
        held.map((row) => row.oid)
      )
      await m.emitMany(
        trx,
        held.map((row) => ({ type: 'conflict', entity: row.id }))
      )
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
