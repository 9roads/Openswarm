import { test } from '@japa/runner'
import { digest } from '#lib/protocol'
import CheckSelection from '#missions/beyond-neptune/check_selection'
import type { CheckSignals } from '#missions/beyond-neptune/types/research'

test.group('Beyond Neptune checklist draws', () => {
  test('the unweighted slot is stable while the other slots respond to evidence and attention', ({
    assert,
  }) => {
    const pool: CheckSignals[] = Array.from({ length: 24 }, (_, i) => ({
      oid: digest('claim-' + i).slice(0, 40),
      near: false,
      waiting: false,
      disputed: false,
      idleDays: 0,
      fresh: false,
      inconclusive: false,
      active: 0,
      familiar: false,
    }))
    const variations: Partial<CheckSignals>[] = [
      { near: true },
      { waiting: true },
      { disputed: true },
      { idleDays: 21 },
      { fresh: true },
      { active: 3 },
      { familiar: true },
      { inconclusive: true },
    ]
    const changed = pool.map((row, i) => ({ ...row, ...variations[i] }))
    const counts = new Map(pool.map((row) => [row.oid, 0]))
    const baseline = new Map(counts)
    for (let i = 0; i < 1000; i++) {
      const draw = new CheckSelection(digest('reader-' + i).slice(0, 40))
      const before = draw.select(pool)
      const after = draw.select(changed)
      assert.equal(after[0].oid, before[0].oid)
      assert.equal(new Set(after.map((r) => r.oid)).size, 4)
      for (const row of before) baseline.set(row.oid, baseline.get(row.oid)! + 1)
      for (const row of after) counts.set(row.oid, counts.get(row.oid)! + 1)
    }
    for (const row of changed.slice(0, 5))
      assert.isAbove(counts.get(row.oid)!, baseline.get(row.oid)!)
    for (const row of changed.slice(5, 8))
      assert.isBelow(counts.get(row.oid)!, baseline.get(row.oid)!)
    for (const n of counts.values()) assert.isAbove(n, 0)
  })
})
