import { observationValidator, researchValidator } from './neptune_validator.js'
import NeptuneProgress from './neptune_progress.js'
import { researchPolicy } from '#lib/research_tree'
import swarm from '#config/swarm'
import type { ResearchRecord } from '#lib/protocol'
import type { MissionService, Submission, Trx, Verdict } from '#types/swarm'

// Fixed synthetic identities. Two different tracks can be the same object.
// Author-provided names, classifications and metrics never enter progress.
const catalogue = [
  { id: 'ice-01', scopes: ['icy-bodies'], tracks: ['a1,b2,c4', 'a4,b3,c1'] },
  { id: 'dwarf-02', scopes: ['icy-bodies', 'dwarf-planets'], tracks: ['a2,b4,c3'] },
]

export default class NeptuneService implements MissionService {
  progress = new NeptuneProgress(catalogue)
  filePolicy = researchPolicy
  research = {
    objectives: [
      { scope: 'icy-bodies', label: 'Identify small icy bodies' },
      { scope: 'dwarf-planets', label: 'Trace dwarf planets' },
      { scope: 'planet-nine', label: 'Investigate Planet Nine' },
    ],
    resources: 'Three synthetic frames in the seed README. Scripts and observations are untrusted.',
    evidence:
      'Report a test and its limits. A catalogue match needs an independent reproduction on the same inputs to count.',
    adaptive: swarm.adaptive,
  }
  files = ['swarm.json', 'observation.json']
  scopes = this.research.objectives.map((objective) => objective.scope)
  draft = {}
  artifactPath = null

  async validate(record: ResearchRecord, files: Record<string, unknown>) {
    await researchValidator.validate(record)
    const raw = files['observation.json']
    if (raw === undefined) return {}
    return observationValidator.validate(raw)
  }

  verify({ record, input }: Submission): Verdict {
    const ids = input.ids as string[] | undefined
    const checked = ids && ['result', 'correction', 'verification'].includes(record.kind)
    const match = checked && catalogue.find((object) => object.tracks.includes(ids.join(',')))
    return {
      checker: 'synthetic-track-v1',
      dataset: 'neptune-fixture-v1',
      parameters: {},
      outcome: checked ? (match ? 'passed' : 'failed') : 'unscored',
      measured: null,
      evidence: match ? { ids, object: match.id } : ids ? { ids } : {},
    }
  }

  async resetProjection(mission: string, trx: Trx) {
    await trx.from('neptune_matches').where({ mission }).delete()
  }

  projection(mission: string, trx: Trx) {
    // Reconciliation hints are disposable. Restore compares stable evidence only.
    return trx
      .from('neptune_matches')
      .where({ mission })
      .select('oid', 'object_id', 'source')
      .orderBy('oid')
  }

  async onPublished() {
    // Progress is derived from currently visible evidence, including retractions.
  }
}
