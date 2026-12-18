import SwarmException from '#exceptions/swarm_exception'

export default class BoundPage {
  static take<T>(items: T[], offset: number, bytes: number) {
    const result: T[] = []
    for (const item of items.slice(0, 8)) {
      const size = Buffer.byteLength(JSON.stringify(item)) + 1
      if (size > bytes) break
      bytes -= size
      result.push(item)
    }
    if (items.length && !result.length) throw new SwarmException('response_limit', 413)
    return { items: result, next: items.length > result.length ? offset + result.length : null }
  }
}
