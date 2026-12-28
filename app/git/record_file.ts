import jsonc from 'jsonc-parser'
import { isDeepStrictEqual } from 'node:util'
import { digest, limits, secretPattern } from '#lib/protocol'
import SwarmException from '#exceptions/swarm_exception'

export default class RecordFile {
  constructor(
    readonly raw: string,
    readonly name = 'swarm.json'
  ) {}

  get sha256() {
    return digest(this.raw)
  }

  parse(): Record<string, unknown> {
    if (Buffer.byteLength(this.raw) > limits.record)
      throw new SwarmException('record_limit', 413, { file: this.name })
    // Native JSON.parse silently accepts the last of two equal (including
    // Unicode-escaped) keys. Walk tokens first with bounded stack depth.
    const keys: Set<string>[] = []
    let depth = 0
    try {
      jsonc.visit(
        this.raw,
        {
          onObjectBegin() {
            keys.push(new Set())
            if (++depth > 8) throw new Error()
          },
          onLiteralValue(value) {
            if (typeof value === 'string' && /[\p{Cs}\0]/u.test(value)) throw new Error()
            if (typeof value === 'number' && !Number.isFinite(value)) throw new Error()
          },
          onObjectProperty(name) {
            if (/[\p{Cs}\0]/u.test(name)) throw new Error()
            const seen = keys.at(-1)!
            if (seen.has(name) || ['__proto__', 'constructor', 'prototype'].includes(name))
              throw new Error()
            seen.add(name)
          },
          onObjectEnd() {
            keys.pop()
            depth--
          },
          onArrayBegin() {
            if (++depth > 8) throw new Error()
          },
          onArrayEnd() {
            depth--
          },
          onError() {
            throw new Error()
          },
        },
        { disallowComments: true }
      )
      const value = JSON.parse(this.raw)
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error()
      if (secretPattern.test(JSON.stringify(value))) throw new Error()
      return value
    } catch {
      throw new SwarmException('unsafe_or_invalid_json', 422, { file: this.name })
    }
  }

  async validate<T>(validator: { validate: (input: unknown) => Promise<T> }): Promise<T> {
    const value = this.parse()
    const checked = await validator.validate(value)
    if (!isDeepStrictEqual(checked, value))
      throw new SwarmException('unexpected_fields', 422, { file: this.name })
    return checked
  }
}
