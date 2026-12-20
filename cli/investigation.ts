import { randomInt, randomUUID } from 'node:crypto'
import {
  existsSync,
  linkSync,
  writeFileSync,
  unlinkSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  rmdirSync,
} from 'node:fs'
import { join } from 'node:path'
import { activities, digest } from '../lib/protocol.js'
import type { ExplorationDecision } from '../types/protocol.js'
import type { Board } from '../types/discovery.js'
import { read } from './git.js'
import type { Client } from './client.js'

export default class Investigation {
  constructor(
    private common: string,
    private api: Client,
    private mission: string
  ) {}

  #install(file: string, value: unknown) {
    const draft = file + '.' + randomUUID()
    writeFileSync(draft, JSON.stringify(value), { mode: 0o600, flag: 'wx' })
    try {
      linkSync(draft, file)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    } finally {
      unlinkSync(draft)
    }
  }

  #file(key: string) {
    if (!/^[A-Za-z0-9._-]{8,100}$/.test(key)) throw new Error('Invalid investigation key')
    return join(this.common, 'swarm-decision-' + digest(key))
  }

  #explore({ draw, probability }: ExplorationDecision) {
    return draw !== null && probability !== null && draw < probability
  }

  // Refresh the board on every read. Only the original draw and its inputs
  // are pinned to this investigation, even when two readers race.
  async decide(key: string = randomUUID(), offset?: string) {
    const file = this.#file(key)
    if (offset !== undefined && !existsSync(file))
      throw new Error('To read another page, pass the original --key from git swarm decide')
    const board = await this.api.request<Board>(
      this.mission + '/explore?offset=' + encodeURIComponent(offset ?? '0')
    )
    if (!existsSync(file)) {
      const { probability, sample } = board.research.exploration
      const draw = probability === null ? null : randomInt(1000000) / 1000000
      this.#install(file, { probability, sample, draw })
    }
    const decision = read<ExplorationDecision>(file)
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

  // Claim the key before asking for the lease. A concurrent replay must
  // never release an attempt another process is still checking out.
  #checkout(key: string) {
    const path = join(this.common, 'swarm-checkout-' + digest(key))
    const token = process.pid + '-' + randomUUID()
    const draft = mkdtempSync(path + '.')
    writeFileSync(join(draft, token), '', { mode: 0o600 })
    const clear = (dir: string, file: string) => {
      // Only remove the unique marker we observed. If a new holder won
      // the race, its nonempty directory cannot be replaced or removed.
      try {
        unlinkSync(join(dir, file))
        rmdirSync(dir)
      } catch {}
    }
    try {
      if (existsSync(path)) {
        const owner = readdirSync(path)[0]
        if (owner && /^[1-9][0-9]*-[0-9a-f-]{36}$/.test(owner)) {
          try {
            process.kill(Number.parseInt(owner, 10), 0)
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ESRCH') clear(path, owner)
          }
        }
      }
      renameSync(draft, path)
    } catch {
      clear(draft, token)
      throw new Error('Investigation checkout in progress. Retry this start after it finishes.')
    }
    return () => clear(path, token)
  }

  start({ key, activity, reason }: { key?: string; activity?: string; reason?: string }) {
    if (!key || !existsSync(this.#file(key)))
      throw new Error('Run git swarm decide first and pass its key with --key')
    if (activity !== undefined && !activities.some((choice) => choice === activity))
      throw new Error('Use explore, develop or verify')
    const decision = read<ExplorationDecision>(this.#file(key))
    return {
      key,
      decision: { ...decision, reason },
      activity: activity ?? (this.#explore(decision) ? 'explore' : 'develop'),
      unlock: this.#checkout(key),
    }
  }
}
