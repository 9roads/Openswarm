import type { Input, Observation } from '#types/beyond_neptune'

// Keep the submitted identifiers in the receipt. Only the identity used for
// comparison and counting is canonical, across detectors and reductions.
export default class Exposure {
  readonly #site: string
  readonly #id: string
  readonly #decam: boolean

  constructor(visit: Observation['measurements'][number], inputs: Input[]) {
    this.#id = visit.exposure.toUpperCase()
    this.#decam = inputs.some(
      (row) =>
        visit.inputs.includes(row.id) &&
        row.source === 'NOIRLab-DECam' &&
        row.exposure === visit.exposure
    )
    this.#site = this.#siteCode(visit.observatory)
  }

  #siteCode(observatory: string) {
    const code = observatory.toUpperCase()
    return this.#decam && code === 'CTIO' ? 'W84' : code
  }

  get validSite() {
    return !this.#decam || this.#site === 'W84'
  }

  get key() {
    return this.#site + ':' + this.#id
  }

  frameKey(sha256: string) {
    return this.#id + ':' + sha256
  }

  matches(visit: Observation['measurements'][number]) {
    return (
      this.#id === visit.exposure.toUpperCase() && this.#site === this.#siteCode(visit.observatory)
    )
  }
}
