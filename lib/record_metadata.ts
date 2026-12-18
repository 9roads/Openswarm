import { secretPattern } from './protocol.js'

// Shared by the standalone CLI and the server's Vine rule. Metadata carries
// descriptions and measurements only. Typed graph edges carry references.
export default class RecordMetadata {
  constructor(private value: unknown) {}

  get valid() {
    return (
      this.value !== null &&
      typeof this.value === 'object' &&
      !Array.isArray(this.value) &&
      this.#safe(this.value, 1) &&
      Buffer.byteLength(JSON.stringify(this.value)) <= 3072
    )
  }

  #safe(value: unknown, depth: number): boolean {
    if (value === null || typeof value === 'boolean') return true
    if (typeof value === 'number') return Number.isFinite(value)
    if (typeof value === 'string') {
      return (
        !/[\p{Cs}\p{Cc}]|(?:bearer\s+\S+|https?:\/\/[^/\s]+@|[?&](?:x-goog-|x-amz-|token=|signature=))/iu.test(
          value
        ) && !secretPattern.test(value)
      )
    }
    if (depth > 4 || typeof value !== 'object') return false
    if (Array.isArray(value))
      return value.length <= 32 && value.every((entry) => this.#safe(entry, depth + 1))
    const entries = Object.entries(value)
    return (
      entries.length <= 32 &&
      entries.every(
        ([key, item]) =>
          /^[a-zA-Z][a-zA-Z0-9._-]{0,47}$/.test(key) &&
          !/^(?:prototype|constructor)$|(?:password|passwd|secret|token|credential|authorization|cookie|api[_.-]?key|private[_.-]?key|signature)/i.test(
            key
          ) &&
          !secretPattern.test(key) &&
          this.#safe(item, depth + 1)
      )
    )
  }
}
