import type { ResearchRecord } from '#types/protocol'

// Scientific methods can overlap. Admission, verification and the branch indexes
// need one workflow role, independent of the order the author chose.
export default class PublicationTypes {
  constructor(readonly values: ResearchRecord['types']) {}

  static label(types: string[]) {
    return types.map((type) => type[0].toUpperCase() + type.slice(1)).join(', ')
  }

  get valid() {
    if (this.values.length === 1) return true
    if (this.values.some((t) => ['hypothesis', 'verification', 'dispute', 'other'].includes(t)))
      return false
    return !(this.values.includes('failure') && this.values.includes('correction'))
  }

  get role() {
    return (
      this.values.find(
        (t) =>
          t === 'hypothesis' ||
          t === 'verification' ||
          t === 'dispute' ||
          t === 'failure' ||
          t === 'correction'
      ) ?? 'result'
    )
  }
}
