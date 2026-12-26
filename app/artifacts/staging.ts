import SwarmException from '#exceptions/swarm_exception'
import type { Artifact } from '#types/swarm'

// Each storage response belongs to a single pending artifact. An absent
// generation permits a new upload but cannot be used to claim verification.
export default class Staging {
  #objects = new Map<string, { row: Artifact; result: PromiseSettledResult<string> }>()

  constructor(pending: Artifact[], results: PromiseSettledResult<string>[]) {
    if (pending.length !== results.length) throw new Error('Incomplete staging results')
    pending.forEach((row, i) => this.#objects.set(row.id, { row, result: results[i] }))
  }

  failed() {
    const ids: string[] = []
    for (const { row, result } of this.#objects.values()) {
      if (
        row.upload_until &&
        result.status === 'rejected' &&
        result.reason instanceof SwarmException &&
        result.reason.code === 'wrong_artifact_size'
      )
        ids.push(row.id)
    }
    return ids
  }

  has(id: string) {
    const object = this.#objects.get(id)
    if (!object) throw new SwarmException('unknown_artifact', 404)
    const { result } = object
    if (result.status === 'fulfilled') return true
    if (result.reason instanceof SwarmException && result.reason.code === 'missing_generation')
      return false
    throw result.reason
  }

  missing() {
    const digests: string[] = []
    for (const { row } of this.#objects.values()) {
      if (!this.has(row.id)) digests.push(row.sha256)
    }
    return digests
  }

  generations() {
    const ids: string[] = []
    const sources: string[] = []
    for (const [id, { result }] of this.#objects) {
      if (result.status === 'rejected') throw result.reason
      ids.push(id)
      sources.push(result.value)
    }
    return { ids, sources }
  }
}
