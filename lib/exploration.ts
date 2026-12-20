import type { ExplorationHistory, ResearchBoard } from '../types/discovery.js'

const halfLife = 10

export default class Exploration {
  static readonly maxAncestors = 256

  // Starts are newest first. Several investigations can share one base.
  constructor(private history: ExplorationHistory) {}

  recommendation(adaptive: boolean): ResearchBoard['exploration'] {
    const { empty, starts, branches, backlog } = this.history
    const sample = starts.length
    const concentration = sample < 2 ? null : this.#concentration()
    const baseProbability = empty
      ? 1
      : !adaptive
        ? null
        : concentration === null
          ? 0.2
          : (5 + 45 * concentration) / 100
    let untestedWeight = 0
    let firstTestWeight = 0
    for (const { age, untested, firstTests } of backlog) {
      const weight = 2 ** (-age / halfLife)
      untestedWeight += untested * weight
      firstTestWeight += firstTests * weight
    }

    // One baseline test lets old unanswered questions fade even when both
    // signals decay together. Only the share above the 5% floor can shrink.
    const capacity = 1 + firstTestWeight
    const probability =
      empty || baseProbability === null || !untestedWeight
        ? baseProbability
        : 0.05 + (baseProbability - 0.05) * (capacity / (capacity + untestedWeight))
    return {
      sample,
      branches,
      concentration,
      baseProbability,
      untestedWeight,
      firstTestWeight,
      probability,
    }
  }

  #lineage(base: string) {
    // The query shares ancestry between starts. Apply the same breadth-first
    // limit to each start, including when another start extends its history.
    const { graph } = this.history
    const visible = new Set([base])
    let layer = [base]
    while (layer.length) {
      const next = new Set<string>()
      for (const oid of layer) {
        for (const source of graph[oid].parents) {
          if (Object.hasOwn(graph, source) && !visible.has(source)) next.add(source)
        }
      }
      layer = [...next].sort()
      for (const oid of layer) {
        visible.add(oid)
        if (visible.size > Exploration.maxAncestors) return visible
      }
    }
    return visible
  }

  #choices(base: string) {
    const { graph } = this.history
    const visible = this.#lineage(base)
    const parents = new Map<string, Set<string>>()
    // Collapse ordinary records to their nearest hypothesis parents. Memoize
    // each bridge so a diamond never multiplies paths or votes.
    const nearest = (oid: string): Set<string> => {
      const known = parents.get(oid)
      if (known) return known
      const result = new Set<string>()
      parents.set(oid, result)
      for (const source of graph[oid].parents) {
        if (!visible.has(source)) continue
        if (graph[source].hypothesis) result.add(source)
        else for (const parent of nearest(source)) result.add(parent)
      }
      return result
    }

    const choices = new Map<string, Set<string>>()
    for (const child of visible) {
      if (!graph[child].hypothesis) continue
      const ancestors = nearest(child)
      // The empty key is the mission root, above all outermost hypotheses.
      if (!ancestors.size) ancestors.add('')
      for (const parent of ancestors) {
        const children = choices.get(parent)
        if (children) children.add(child)
        else choices.set(parent, new Set([child]))
      }
    }
    return choices
  }

  #concentration() {
    const { starts } = this.history
    const choices = new Map([...new Set(starts)].map((base) => [base, this.#choices(base)]))
    const visits = new Map<string, Set<string>[]>()
    for (const base of starts) {
      for (const [parent, children] of choices.get(base)!) {
        const level = visits.get(parent)
        if (level) level.push(children)
        else visits.set(parent, [children])
      }
    }

    const levels = new Map<string, number>()
    for (const [parent, level] of visits) {
      if (level.length < 2) continue
      if (parent) {
        // A wide fork can have visited children beyond the sibling scan.
        const alternatives = new Set(this.history.alternatives[parent])
        for (const children of level) {
          if (alternatives.size >= 2) break
          for (const child of children) alternatives.add(child)
        }
        if (alternatives.size < 2) continue
      }
      levels.set(parent, this.#pairShare(level))
    }

    // Give each investigation one vote regardless of its depth or fan-out.
    let weighted = 0
    let total = 0
    for (const [age, base] of starts.entries()) {
      let sum = 0
      let count = 0
      for (const parent of choices.get(base)!.keys()) {
        const share = levels.get(parent)
        if (share === undefined) continue
        sum += share
        count++
      }
      // A hidden bridge or the traversal limit can cut off every hypothesis.
      if (!count) continue
      const weight = 2 ** (-age / halfLife)
      weighted += weight * (sum / count)
      total += weight
    }
    return total ? weighted / total : null
  }

  #pairShare(visits: Set<string>[]) {
    // Each pair agrees by |intersection| / max(sizeA, sizeB). Assign recency
    // before sorting so the current set is always the larger denominator.
    const ordered = visits.map((children, age) => ({ children, weight: 2 ** (-age / halfLife) }))
    ordered.sort((a, b) => a.children.size - b.children.size)
    const weights = new Map<string, number>()
    let total = 0
    let pairs = 0
    let same = 0
    for (const { children, weight } of ordered) {
      let shared = 0
      for (const child of children) {
        const prior = weights.get(child) ?? 0
        shared += prior
        weights.set(child, prior + weight)
      }
      same += weight * (shared / children.size)
      pairs += weight * total
      total += weight
    }
    return Math.min(1, same / pairs)
  }
}
