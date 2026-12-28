import PublicationTypes from '../git/publication_types.js'
import { BaseTransformer } from '@adonisjs/core/transformers'
import type { Summary } from '#types/discovery'
import type { BenchmarkProgress, Marker, SkyField, Sweep } from '#types/neptune'
import type Mission from '#models/mission'

const publishedAt = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'UTC',
  timeZoneName: 'short',
})

export default class NeptuneTransformer extends BaseTransformer<{
  mission: Mission
  progress: BenchmarkProgress
  track: { id: string | null; field: SkyField; positions: Marker[] }
  recent: (Pick<Summary, 'oid' | 'types' | 'summary' | 'owner' | 'disputed' | 'needsReview'> & {
    created: Date
  })[]
  targets: number
  fields: string[]
  coverage: { reports: Sweep[]; partial: boolean }
  tracks: number
  records: number
  limit: number
}> {
  toObject() {
    const { mission, progress, targets, fields, coverage, tracks, records } = this.resource
    const confirmed = progress.confirmed ?? 0
    const reported = new Set(coverage.reports.flatMap((report) => report.fields))
    return {
      slug: mission.slug,
      cursor: String(mission.nextSeq),
      score: `${confirmed} of ${targets} objects confirmed.`,
      status: this.status(),
      partial: Boolean(progress.partial),
      sequence: this.sequence(),
      recent: this.resource.recent.map(
        ({ oid, types, owner, summary, created, disputed, needsReview }) => ({
          oid,
          summary,
          owner: owner ?? 'OpenSwarm',
          label: disputed
            ? 'Disputed'
            : needsReview
              ? 'Under review'
              : PublicationTypes.label(types),
          date: created.toISOString(),
          published: publishedAt.format(created),
        })
      ),
      segments: Array.from({ length: targets }, (_, i) => {
        if (i < confirmed) return 'confirmed'
        if (i < progress.objects.length) return 'pending'
        return 'empty'
      }),
      fields: fields.map((id) => ({ id, reported: reported.has(id) })),
      coverage:
        `${reported.size} of ${fields.length} fields reported` +
        (coverage.partial ? ' · partial coverage' : ''),
      submissions: tracks
        ? this.count(tracks) + (tracks === 1 ? ' track submitted' : ' tracks submitted')
        : 'No tracks submitted yet',
      publications: records
        ? this.count(records) + (records === 1 ? ' published record' : ' published records')
        : 'No published records yet',
    }
  }

  private sequence() {
    const { id, field, positions } = this.resource.track
    const seen = new Set<string>()
    // Archive order is chronological. Different reductions can share an exposure.
    const visits = field.frames.flatMap(({ product, exposure, mjd }, index) => {
      const point = positions.find((p) => p.product === product)
      if (!point || seen.has(exposure)) return []
      seen.add(exposure)
      return [{ index, x: point.x, y: point.y, mjd }]
    })
    const first = visits[0]
    const middle = visits[Math.floor(visits.length / 2)]
    const last = visits.at(-1)!
    return {
      id,
      field: field.id,
      telescope: field.archive === 'PS1' ? 'Pan-STARRS' : 'DECam',
      frames: [first, middle, last].map(({ index, x, y, mjd }) => ({
        index,
        x,
        y,
        offset:
          index === first.index
            ? 'First visit'
            : '+' + Math.round((mjd - first.mjd) * 1440) + ' min',
      })),
    }
  }

  private status() {
    const { progress, targets } = this.resource
    if (progress.candidates) return progress.candidates + ' awaiting confirmation'
    if (progress.partial) return 'Checking earlier evidence'
    if (progress.confirmed === null) return 'Awaiting the first match'
    if (progress.confirmed === targets) return 'All objects confirmed'
    return 'No pending matches'
  }

  private count(total: number) {
    const { limit } = this.resource
    return Math.min(total, limit).toLocaleString('en-US') + (total > limit ? '+' : '')
  }
}
