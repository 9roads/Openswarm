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
import type { ResearchBoard } from '../types/discovery.js'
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

  // Install a single decision atomically before making an attempt. A retry
  // with the same key reuses it even if the board has changed in the meantime.
  async decide(key = randomUUID() as string) {
    if (!/^[A-Za-z0-9._-]{8,100}$/.test(key)) throw new Error('Invalid investigation key')
    const file = join(this.common, 'swarm-decision-' + digest(key))
    if (!existsSync(file)) {
      const { research } = await this.api.request<{ research: ResearchBoard }>(
        this.mission + '/explore'
      )
      const { probability, sample } = research.exploration
      const draw = probability === null ? null : randomInt(1000000) / 1000000
      this.#install(file, { probability, sample, draw })
    }
    const decision = read<ExplorationDecision>(file)
    const explore =
      decision.draw !== null &&
      decision.probability !== null &&
      decision.draw < decision.probability
    return {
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

  async start(
    base: string,
    intent: string,
    flags: {
      activity?: string
      reason?: string
      key?: string
      scope?: string
      dir?: string
    }
  ) {
    const { activity, reason, scope, dir } = flags
    if (activity !== undefined && !activities.some((choice) => choice === activity))
      throw new Error('Use explore, develop or verify')
    // The automatic retry key can change after a successful checkout.
    // Lock the stable argument set before reading it, through cleanup.
    const name = digest(JSON.stringify([base, intent, scope, dir, activity, reason]))
    const pending = join(this.common, 'swarm-start-' + name)
    const releasePending = flags.key ? undefined : this.#checkout('start:' + name)
    let releaseKey: (() => void) | undefined
    const unlock = () => {
      releaseKey?.()
      releasePending?.()
    }
    try {
      if (!flags.key && !existsSync(pending)) this.#install(pending, randomUUID())
      const key = flags.key ?? read<string>(pending)
      releaseKey = this.#checkout(key)
      const result = await this.decide(key)
      return {
        key: result.key,
        decision: { ...result.decision, reason },
        activity: activity ?? (result.suggestion === 'explore' ? 'explore' : 'develop'),
        unlock,
        done: () => {
          if (!flags.key && existsSync(pending)) unlinkSync(pending)
        },
      }
    } catch (error) {
      unlock()
      throw error
    }
  }
}
