import { BaseTransformer } from '@adonisjs/core/transformers'
import type { GraphPage } from '#types/beyond_neptune'

const day = new Intl.DateTimeFormat('en-US', { dateStyle: 'long', timeZone: 'UTC' })

export default class BeyondGraphTransformer extends BaseTransformer<GraphPage> {
  static reports(data: Pick<GraphPage, 'recent' | 'links'>) {
    const sources = new Map<string, string[]>()
    for (const { source, dependent } of data.links) {
      if (!sources.has(dependent)) sources.set(dependent, [])
      sources.get(dependent)!.push(source)
    }
    return data.recent.map(
      ({ oid, scope, kind, summary, subject, item, handle, disputed, created_at }) => ({
        oid,
        scope,
        handle,
        summary,
        disputed,
        date: day.format(created_at),
        label: subject || [item ?? kind.replaceAll('_', ' '), handle].join(' · '),
        sources: sources.get(oid) ?? [],
      })
    )
  }

  toObject() {
    const { revision, earlier, recent } = this.resource
    return {
      revision,
      earlier: earlier
        ? {
            label:
              earlier.count.toLocaleString('en-US') +
              (earlier.capped ? '+' : '') +
              (earlier.count === 1 ? ' earlier investigation' : ' earlier investigations'),
            dependents: earlier.dependents,
          }
        : null,
      caption: earlier
        ? 'Latest ' + recent.length.toLocaleString('en-US') + ' investigations'
        : null,
      reports: BeyondGraphTransformer.reports(this.resource),
    }
  }
}
