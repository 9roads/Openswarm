import { digest } from '#lib/protocol'

import type { CheckSignals } from '#types/beyond_neptune'

// The discovery page has one unweighted pick and three weighted draws without
// replacement. Only the first page is sampled. Browsing never depends on scores.
export default class CheckSelection {
  static readonly window = 24
  static readonly size = 4

  constructor(private pivot: string) {}

  private weight(row: CheckSignals) {
    const priority =
      1 +
      (row.near ? 3 : 0) +
      (row.waiting ? 1.5 : 0) +
      (row.disputed ? 2 : 0) +
      Math.min(row.idleDays / 14, 1) * 1.5 +
      (row.fresh ? 0.5 : 0)
    const attention = 1 + Math.min(row.active, 6) + (row.familiar ? 2 : 0)
    return (priority * (row.inconclusive && row.idleDays < 2 ? 0.65 : 1)) / attention
  }

  select<T extends CheckSignals>(pool: T[]): T[] {
    // Separate parts of the draw keep the first choice independent of the race.
    const draws = pool.map((row) => {
      const bits = digest(this.pivot + row.oid)
      const uniform = Number.parseInt(bits.slice(0, 12), 16)
      const u = (Number.parseInt(bits.slice(12, 24), 16) + 0.5) / 2 ** 48
      return { row, uniform, time: -Math.log(u) / this.weight(row) }
    })
    if (!draws.length) return []
    const first = draws.reduce((a, b) => (a.uniform < b.uniform ? a : b))
    const weighted = draws.filter((d) => d !== first).sort((a, b) => a.time - b.time)
    return [first, ...weighted.slice(0, CheckSelection.size - 1)].map((d) => d.row)
  }
}
