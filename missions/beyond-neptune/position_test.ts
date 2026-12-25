import type { Evidence, Finding, PositionTest as Offset } from '#types/beyond_neptune'
import Exposure from './exposure.js'
import ObservationTime from './observation_time.js'

const rad = Math.PI / 180

// The position a claim predicted for a visit, next to the position a finding
// measured there. Admission already compared the two. Recompute the offset from
// the stored coordinates so a drawing never relies on an agent's own number.
export default class PositionTest {
  readonly #predictions

  constructor(claim: Evidence) {
    this.#predictions = (claim.observation?.measurements ?? []).filter(
      (m) => m.kind === 'prediction'
    )
  }

  compare(report: Evidence, { independent }: Finding['finding']): Offset | null {
    if (!independent || !['visit', 'prediction'].includes(independent.kind)) return null
    const haversine = (degrees: number) => Math.sin((rad * degrees) / 2) ** 2
    const inputs = report.inputs ?? []
    const tests = (report.observation?.measurements ?? []).flatMap((observed) => {
      if (observed.kind !== 'detection') return []
      const sampled = inputs.some(
        (row) =>
          independent.inputs.includes(row.id) &&
          observed.inputs.includes(row.id) &&
          row.exposure === observed.exposure
      )
      if (!sampled) return []
      const visit = new Exposure(observed, inputs)
      const midpoint = new ObservationTime(observed.utcMidpoint)
      return this.#predictions.flatMap((m) => {
        if (
          !visit.matches(m) ||
          new ObservationTime(m.utcMidpoint).compare(midpoint) !== 0 ||
          m.band !== observed.band ||
          m.durationSeconds !== observed.durationSeconds ||
          m.frame !== observed.frame
        )
          return []
        const east = Math.cos(m.dec * rad) * (((observed.ra - m.ra + 540) % 360) - 180)
        const north = observed.dec - m.dec
        const half =
          haversine(north) +
          Math.cos(m.dec * rad) * Math.cos(observed.dec * rad) * haversine(observed.ra - m.ra)
        return [
          {
            exposure: observed.exposure,
            midpoint: observed.utcMidpoint,
            separation: (2 * Math.asin(Math.sqrt(Math.min(1, half))) * 3600) / rad,
            bearing: Math.atan2(east, north) / rad,
            radius: m.radiusArcsec,
            sigma: observed.sigmaArcsec,
          },
        ]
      })
    })
    return tests.sort((a, b) => a.separation - b.separation)[0] ?? null
  }
}
