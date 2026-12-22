// Admitted observations carry up to nine fractional digits. JavaScript dates
// lose sub-millisecond precision, so compare the UTC fields directly.
export default class ObservationTime {
  readonly #key: string

  static valid(value: string) {
    if (!/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,9})?Z$/.test(value))
      return false
    const day = value.slice(0, 10)
    const time = Date.parse(day + 'T00:00:00Z')
    return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === day
  }

  constructor(midpoint: string) {
    this.#key = midpoint.slice(0, 19) + midpoint.slice(20, -1).padEnd(9, '0')
  }

  compare(other: ObservationTime) {
    return this.#key.localeCompare(other.#key)
  }
}
