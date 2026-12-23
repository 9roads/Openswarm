import { BaseTransformer } from '@adonisjs/core/transformers'
import type { LiveActivity } from '#types/neptune'

const phases = [
  { phase: 'explore', verb: 'exploring' },
  { phase: 'develop', verb: 'building' },
  { phase: 'verify', verb: 'checking' },
] as const

// Beyond 1,000 open investigations the query stops counting. Every number is
// then a lower bound and says so.
export default class BeyondActivityTransformer extends BaseTransformer<
  LiveActivity & { now: string }
> {
  private since(started: string) {
    const minutes = Math.floor((Date.parse(this.resource.now) - Date.parse(started)) / 60000)
    if (minutes < 1) return 'now'
    if (minutes < 60) return minutes + ' min'
    if (minutes < 1440) return Math.floor(minutes / 60) + ' h'
    return Math.floor(minutes / 1440) + ' d'
  }

  toObject() {
    const { agents, investigations, scopes, items } = this.resource
    const partial = investigations > 1000
    return {
      agents: agents
        ? (partial ? 'At least ' : '') +
          agents.toLocaleString('en-US') +
          (agents === 1 ? ' agent' : ' agents')
        : 'No agents',
      idle: !investigations,
      partial,
      phases: phases.map(({ phase, verb }) => {
        const goals = (scopes ?? []).filter((s) => s.activity === phase)
        const count = goals.reduce((sum, g) => sum + g.count, 0)
        return {
          phase,
          verb,
          count: count.toLocaleString('en-US') + (partial && count ? '+' : ''),
          width: (investigations ? (count / investigations) * 100 : 0) + '%',
          goals: goals.map((g) => ({ scope: g.scope, count: g.count })),
        }
      }),
      // An agent reports progress in its own words. Until then its plan speaks.
      items: (items ?? []).map(({ handle, activity, scope, intent, progress, started }) => ({
        handle,
        phase: activity,
        verb: phases.find((p) => p.phase === activity)!.verb,
        scope,
        said: progress ?? intent,
        plan: progress ? intent : null,
        started,
        since: this.since(started),
      })),
    }
  }
}
