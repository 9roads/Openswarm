import { randomInt, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { activities, digest } from '../lib/protocol.js'
import type { ExplorationDecision } from '../types/protocol.js'
import type { Board } from '../types/discovery.js'
import Workspace, { State, type MissionWorkspace } from './workspace.js'
import type { Client } from './client.js'

export default class Investigation {
  constructor(
    private project: MissionWorkspace,
    private api: Client,
    private mission: string
  ) {}

  #file(key: string) {
    if (!/^[A-Za-z0-9._-]{8,100}$/.test(key)) throw new Error('Invalid investigation key')
    return join(this.project.journal, 'swarm-decision-' + digest(key))
  }

  #explore({ draw, probability }: ExplorationDecision) {
    return draw !== null && probability !== null && draw < probability
  }

  // Refresh the board on every read. Only the original draw and its inputs
  // are pinned to this investigation, even when two readers race.
  async decide(key: string = randomUUID(), offset?: string, checks?: string) {
    const file = this.#file(key)
    if ((offset !== undefined || checks !== undefined) && !existsSync(file))
      throw new Error('To read another page, pass the original --key from openswarm decide')
    const query = new URLSearchParams({ offset: offset ?? '0' })
    if (checks !== undefined) query.set('checks', checks)
    const board = await this.api.request<Board>(this.mission + '/explore?' + query)
    const decision = await this.project.withRegistration(() => {
      if (!existsSync(file)) {
        const { probability, sample } = board.research.exploration
        const draw = probability === null ? null : randomInt(1000000) / 1000000
        State.save(file, { probability, sample, draw })
      }
      return State.read<ExplorationDecision>(file)
    })
    if (decision.probability === null)
      return {
        ...board,
        key,
        decision,
        suggestion: 'free choice',
        guidance: 'Choose Explore, Develop or Verify with --activity after reading the board.',
      }
    const explore = this.#explore(decision)
    return {
      ...board,
      key,
      decision,
      suggestion: explore ? 'explore' : 'develop or verify',
      guidance: explore
        ? 'Explore a different explanation or method at any depth. Find the closest work and propose a test that distinguishes the two. Keep refinements under Develop.'
        : "Develop an existing approach by improving it, testing assumptions or investigating failures. Verify a peer's result by reproducing it independently. Explain an override with --reason.",
    }
  }

  start({ key, activity, reason }: { key?: string; activity?: string; reason?: string }) {
    if (!key || !existsSync(this.#file(key)))
      throw new Error('Run openswarm decide first and pass its key with --key')
    if (activity !== undefined && !activities.some((choice) => choice === activity))
      throw new Error('Use explore, develop or verify')
    const decision = State.read<ExplorationDecision>(this.#file(key))
    return {
      key,
      decision: { ...decision, reason },
      activity: activity ?? (this.#explore(decision) ? 'explore' : 'develop'),
      // Claim the decision before asking for the lease. A concurrent replay
      // must not release an attempt another process is still checking out.
      unlock: Workspace.lockCheckout(join(this.project.journal, 'swarm-checkout-' + digest(key))),
    }
  }
}
