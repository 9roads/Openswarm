import type { ResearchBoard } from '../types/discovery.js'

// The sample counts distinct owners with active development work.
export default class Exploration {
  constructor(
    private sample: number,
    private pairs: number,
    private branches: number
  ) {}

  recommendation(empty: boolean, adaptive: boolean): ResearchBoard['exploration'] {
    const { sample, pairs, branches } = this
    const concentration = sample < 2 ? null : pairs / (sample * (sample - 1))
    const probability = empty
      ? 1
      : !adaptive
        ? null
        : concentration === null
          ? 0.2
          : (5 + 45 * concentration) / 100
    return { sample, branches, concentration, probability }
  }
}
