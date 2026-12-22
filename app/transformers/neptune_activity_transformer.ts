import { BaseTransformer } from '@adonisjs/core/transformers'
import type { LiveActivity } from '#types/neptune'

const phases = {
  explore: 'Exploring',
  develop: 'Developing',
  verify: 'Verifying',
} as const

const clock = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'UTC',
  hour: '2-digit',
  minute: '2-digit',
  timeZoneName: 'short',
})

export default class NeptuneActivityTransformer extends BaseTransformer<
  LiveActivity & { cursor: string }
> {
  forBeyond() {
    const { cursor, items, ...summary } = this.toObject()
    return { ...summary, items: items.map(({ tip, ...publicItem }) => publicItem) }
  }

  toObject() {
    const { cursor, agents, investigations, exploring, developing, verifying, items } =
      this.resource
    const partial = investigations > 1000
    const count = agents.toLocaleString('en-US')
    return {
      cursor,
      agents: agents
        ? (partial ? 'At least ' : '') + count + (agents === 1 ? ' active agent' : ' active agents')
        : 'No active agents',
      work:
        investigations === 1
          ? '1 investigation'
          : (partial ? '1,000+' : investigations.toLocaleString('en-US')) + ' investigations',
      phases:
        partial || !investigations
          ? []
          : [
              { label: phases.explore, count: exploring },
              { label: phases.develop, count: developing },
              { label: phases.verify, count: verifying },
            ].map(({ label, count: value }) => ({
              label,
              count: value,
              width: (value / investigations) * 100 + '%',
            })),
      more: investigations > (items?.length ?? 0),
      items: (items ?? []).map(({ handle, activity, intent, progress, tip, started }) => ({
        handle,
        phase: phases[activity],
        intent,
        progress,
        tip,
        started,
        time: clock.format(new Date(started)),
      })),
    }
  }
}
