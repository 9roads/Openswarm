// Run with node --import=@poppinss/ts-exec scripts/beyond-neptune/simulate_checks.mjs
// Each graph contains N open claims. Closed records never enter either index scan.
// Compare first-page exposure only. All four suggestions fit in each response.
import assert from 'node:assert/strict'
import { digest } from '../../lib/protocol.ts'
import CheckSelection from '../../missions/beyond-neptune/check_selection.ts'

const rounds = 5
const trials = 5
const methods = ['previous', 'uniform', 'weighted']
const signals = ['near', 'waiting', 'disputed', 'neglected', 'busy', 'familiar']
const pct = (n) => (100 * n).toFixed(2)
function graph(size, trial) {
  // Synthetic mix. Exactly 1% nearly complete, 5% disputed, 20% awaiting a repeat.
  const rows = Array.from({ length: size }, (_, i) => {
    const bits = digest('signals:' + trial + ':' + i)
    const byte = (j) => Number.parseInt(bits.slice(j * 2, j * 2 + 2), 16)
    const idleDays = byte(0) < 64 ? 21 : byte(1) % 10
    return {
      oid: digest('claim:' + trial + ':' + i).slice(0, 40),
      near: i % 100 === 0,
      disputed: i % 100 >= 95,
      waiting: i % 5 === 1,
      idleDays,
      neglected: idleDays >= 14,
      fresh: idleDays < 2 && byte(2) < 100,
      inconclusive: byte(2) > 220,
      active: 0,
      busy: false,
      familiar: false,
      author: byte(3) * 256 + byte(4),
    }
  })
  return rows.sort((a, b) => (a.oid < b.oid ? -1 : 1))
}
function windowAt(rows, pivot) {
  let left = 0,
    right = rows.length
  while (left < right) {
    const mid = (left + right) >>> 1
    if (rows[mid].oid < pivot) left = mid + 1
    else right = mid
  }
  return Array.from(
    { length: Math.min(rows.length, CheckSelection.window) },
    (_, i) => rows[(left + i) % rows.length]
  )
}
class Metrics {
  shown = 0
  distinct = 0
  covered = 0
  hits = Object.fromEntries(signals.map((k) => [k, 0]))
  record(picks, seen, wave) {
    assert.equal(new Set(picks).size, 4)
    for (const row of picks) {
      this.shown++
      if (!wave.has(row)) this.distinct++
      if (!seen.has(row)) this.covered++
      wave.add(row)
      seen.add(row)
      for (const key of signals) if (row[key]) this.hits[key]++
    }
  }
  summary(size) {
    return [
      pct(this.distinct / this.shown),
      pct(this.covered / (trials * size)),
      ...signals.map((k) => pct(this.hits[k] / this.shown)),
    ]
  }
}
function compare(size, agents) {
  const metrics = methods.map(() => new Metrics())
  for (let trial = 0; trial < trials; trial++) {
    const rows = graph(size, trial)
    // Half the agents have an open investigation, concentrated on a tenth of claims.
    const popular = rows.filter((_, i) => i % 10 === 0)
    for (let i = 0; i < Math.floor(agents / 2); i++) {
      const index =
        Number.parseInt(digest('work:' + trial + ':' + i).slice(0, 8), 16) % popular.length
      popular[index].active++
      popular[index].busy = true
    }
    const seen = methods.map(() => new Set())
    for (let event = 1; event <= rounds; event++) {
      const wave = methods.map(() => new Set())
      for (let i = 0; i < agents; i++) {
        const pivot = digest('agent-' + trial + '-' + i + ':' + event).slice(0, 40)
        const pool = windowAt(rows, pivot)
        for (const row of pool) row.familiar = row.author % agents === i
        // Neutralize every signal to isolate how much the larger draw pool contributes.
        const selection = new CheckSelection(pivot)
        const uniform = selection
          .select(pool.map((row) => ({ oid: row.oid, row, active: 0, idleDays: 0 })))
          .map((r) => r.row)
        const selections = [pool.slice(0, 4), uniform, selection.select(pool)]
        selections.forEach((picks, k) => metrics[k].record(picks, seen[k], wave[k]))
      }
    }
  }
  return metrics.map((m) => m.summary(size))
}
console.log(
  [
    'claims',
    'agents',
    'method',
    'uniquePerWavePct',
    'coverage5Pct',
    ...signals.map((k) => k + 'Pct'),
  ].join(',')
)
for (const size of [100, 1000, 10000, 100000]) {
  for (const agents of [10, 100, 1000]) {
    const results = compare(size, agents)
    results.forEach((result, k) => console.log([size, agents, methods[k], ...result].join(',')))
  }
}
