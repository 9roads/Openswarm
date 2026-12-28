import { readFileSync } from 'node:fs'
import { digest } from '#lib/protocol'
import type { Submission, Verdict } from '#types/swarm'
import { clues } from './clues.js'

const checker = digest(readFileSync(new URL('./checker.ts', import.meta.url)))

export default class GridChecker {
  #matchedLines(rows: string[]) {
    const columns = clues.map((_, i) => rows.map((row) => row[i]).join(''))
    return [...rows, ...columns].filter(
      (line, i) => line.replace(/^0+|0+$/g, '') === '1'.repeat(clues[i % 5])
    ).length
  }

  verify({ input, record }: Submission): Verdict {
    const rows = input.rows as string[]
    const matched = this.#matchedLines(rows)
    const outcome = record.types.includes('hypothesis')
      ? 'unscored'
      : matched === 10
        ? 'passed'
        : 'failed'
    return {
      checker,
      dataset: digest(JSON.stringify(clues)),
      parameters: { clues },
      outcome,
      measured: outcome === 'unscored' ? null : matched,
      evidence: { rows, matched },
    }
  }
}
