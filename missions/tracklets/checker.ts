import { readFileSync } from 'node:fs'
import { digest } from '#lib/protocol'
import type { Submission, Verdict } from '#types/swarm'
import type { Detection } from '#types/tracklets'
import { catalog, dataset } from './catalog.js'

const checker = digest(readFileSync(new URL('./checker.ts', import.meta.url)))

export default class MotionChecker {
  #residuals(points: Detection[]) {
    return points.slice(2).map((point, i) => ({
      frame: point.frame,
      x: point.x - 2 * points[i + 1].x + points[i].x,
      y: point.y - 2 * points[i + 1].y + points[i].y,
    }))
  }

  verify({ input, record }: Submission): Verdict {
    const ids = input.ids as string[]
    const measurements = this.#residuals(ids.map((id) => catalog[record.scope][id]))
    const measured = Math.max(...measurements.flatMap((r) => [Math.abs(r.x), Math.abs(r.y)]))
    const outcome = record.types.includes('hypothesis')
      ? 'unscored'
      : measured === 0
        ? 'passed'
        : 'failed'
    return {
      checker,
      dataset: digest(dataset + record.scope),
      parameters: { interval: 1, tolerance: 0 },
      outcome,
      measured: outcome === 'unscored' ? null : measured,
      evidence: { ids, residuals: measurements },
    }
  }
}
