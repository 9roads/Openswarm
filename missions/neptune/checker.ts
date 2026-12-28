import PublicationTypes from '../../app/git/publication_types.js'
import { readFileSync } from 'node:fs'
import { digest } from '#lib/protocol'
import type { Submission, Verdict } from '#types/swarm'
import type { Observation } from '#types/neptune'
import { survey, dataset, parameters } from './survey.js'

export { dataset, parameters }
// Bind both the admission contract and the matching rule to the verdict.
export const checker = digest(
  ['checker', 'survey', 'neptune_validator']
    .map((file) => digest(readFileSync(new URL('./' + file + '.ts', import.meta.url))))
    .join(':')
)

// The admitted manifest is byte-sorted and contains only regular files.
// A project version includes helpers, configuration and dependency declarations,
// independently of observations, submission metadata and large data inputs.
export class ResearchProject {
  constructor(readonly manifest: Submission['manifest']) {}

  get version() {
    const files = this.manifest?.filter((file) => file.path.startsWith('research/'))
    if (!files?.some((file) => file.path.endsWith('.py') && file.bytes > 0)) return null
    return digest(JSON.stringify(files.map(({ path, sha256 }) => [path, sha256])))
  }
}

export default class SkyCheck {
  verify({ record, input, manifest }: Submission): Verdict {
    const verdict = { checker, dataset, parameters, measured: null }
    // A reproduction inherits the original batch through its verifies edge.
    // Admission already enforces identical inputs except for swarm.json.
    const fields = record.metadata?.fields
    const method = new ResearchProject(manifest).version
    if (
      !method ||
      !['result', 'correction', 'verification'].includes(new PublicationTypes(record.types).role) ||
      (new PublicationTypes(record.types).role !== 'verification' && !Array.isArray(fields))
    )
      return { ...verdict, outcome: 'unscored', evidence: {} }

    if (!input.field) return { ...verdict, outcome: 'unscored', evidence: { method } }
    const track = input as Observation
    const object = survey.match(track)
    const tile = survey.field(track.field)
    const ids = track.measurements.map((p) => {
      const frame = tile.frames.find((f) => f.product === p.product)!
      return [
        track.field,
        frame.product,
        frame.detector,
        frame.mjd.toFixed(8) + ' UTC MJD',
        p.kind,
        p.ra.toFixed(8),
        p.dec.toFixed(8),
        '±' + p.sigma + ' arcsec',
      ].join(' ')
    })
    const positions = survey.positions(
      track.field,
      track.measurements.filter((p) => p.kind === 'detection')
    )
    const evidence = { ids, field: track.field, method, positions }
    return {
      ...verdict,
      outcome: object ? 'passed' : 'failed',
      evidence: object ? { ...evidence, object: object.id } : evidence,
    }
  }
}
