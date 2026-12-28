import PublicationTypes from '../../app/git/publication_types.js'
import { isDeepStrictEqual } from 'node:util'
import CandidateInvestigations from './candidate_investigations.js'
import {
  findingValidator,
  observationValidator,
  researchValidator,
  resolutionValidator,
  sweepValidator,
} from './neptune_validator.js'
import { membershipValidator } from './discovery_validator.js'
import SkyCheck, { ResearchProject } from './checker.js'
import { survey } from './survey.js'
import NeptuneProgress from './neptune_progress.js'
import { researchPolicy } from '#lib/research_tree'
import SwarmException from '#exceptions/swarm_exception'
import type { ResearchRecord } from '#lib/protocol'
import type { MissionService, Publication, Submission, Trx } from '#types/swarm'

export default class NeptuneService implements MissionService {
  investigations = new CandidateInvestigations()
  progress = new NeptuneProgress(survey.catalogue)
  verify = new SkyCheck().verify
  allowObjectionReviews = true
  filePolicy = researchPolicy
  research = {
    objectives: [
      { scope: 'icy-bodies', label: 'Identify small icy bodies' },
      { scope: 'dwarf-planets', label: 'Trace dwarf planets' },
      { scope: 'planet-nine', label: 'Test very slow motion' },
    ],
    resources:
      'Search 64 DECam and PS1 regions. See the FITS bundle, three practice fields and separate Rubin leads in followup.json.',
    evidence:
      'Compare tracks before opening a discovery. Join matches via metadata.discovery and builds_on. For research.openChecks or research.rechecks, read the discovery history, choose an observation and cite the exact track tested. Reproduce only peer tracks. See README.md.',
  }
  metadataLinks = { discovery: 'builds_on' }
  files = ['swarm.json', 'observation.json']
  scopes = this.research.objectives.map((objective) => objective.scope)
  draft = {}
  artifactPath = null

  checklist(mission: string, pivot: string, offset: number, owner: number | undefined) {
    return this.investigations.checklist(mission, pivot, offset, owner)
  }

  async authorize({ record, manifest }: Submission, publication: Publication, trx: Trx) {
    if (typeof record.metadata?.discovery === 'string') {
      if (!new ResearchProject(manifest).version) throw new SwarmException('missing_detector', 422)
      return this.investigations.requireDiscovery(trx, publication, record.metadata.discovery)
    }
    if (record.metadata?.resolution) {
      const finding = record.links.find((l) => l.relation === 'uses_data')!
      const objection = record.links.find((l) => l.relation === 'builds_on')!
      return this.investigations.requireObjection(
        trx,
        publication,
        record.scope,
        finding.target,
        objection.target
      )
    }
    if (!record.metadata?.check) return
    const relation = record.types.includes('verification') ? 'verifies' : 'builds_on'
    const source = record.links.find((l) => l.relation === relation)!
    await this.investigations.requireCandidate(
      trx,
      publication,
      source.target,
      record.scope,
      record.metadata.check === 'reproduction'
    )
  }

  async validate(record: ResearchRecord, files: Record<string, unknown>) {
    const role = new PublicationTypes(record.types).role
    await researchValidator.validate(record)
    const sweep =
      record.metadata && Object.hasOwn(record.metadata, 'fields')
        ? await sweepValidator.validate(record.metadata)
        : null
    const raw = files['observation.json']
    if (record.metadata && Object.hasOwn(record.metadata, 'discovery')) {
      const { discovery } = await membershipValidator.validate(record.metadata)
      if (
        !sweep ||
        raw === undefined ||
        !['result', 'correction'].includes(role) ||
        !record.links.some((l) => l.relation === 'builds_on' && l.target === discovery)
      )
        throw new SwarmException('invalid_discovery_link', 422)
    }
    if (record.metadata && Object.hasOwn(record.metadata, 'resolution')) {
      await resolutionValidator.validate(record.metadata)
      if (
        role !== 'result' ||
        raw !== undefined ||
        sweep ||
        Object.hasOwn(record.metadata, 'check') ||
        record.links.length !== 2 ||
        !record.links.some((l) => l.relation === 'uses_data') ||
        !record.links.some((l) => l.relation === 'builds_on')
      )
        throw new SwarmException('invalid_resolution', 422)
    }
    if (record.metadata && Object.hasOwn(record.metadata, 'check')) {
      const { check, outcome } = await findingValidator.validate(record.metadata)
      // Only a successful reproduction may use the benchmark's exact-input
      // verification path. Negative checks must never earn simulation credit.
      const repeat = check === 'reproduction' && outcome === 'supports'
      const targets = record.links.filter((l) => l.relation === 'builds_on')
      if (
        sweep ||
        (repeat
          ? role !== 'verification' || !raw || targets.length > 0
          : !['result', 'failure'].includes(role) || raw !== undefined || targets.length !== 1)
      )
        throw new SwarmException('invalid_check_finding', 422)
    }
    if (raw === undefined) return {}
    const observation = await observationValidator.validate(raw)
    // Vine strips unknown keys. Keep the published measurement format exact.
    if (!isDeepStrictEqual(observation, raw)) throw new SwarmException('invalid_observation', 422)
    if (sweep && !sweep.fields.includes(observation.field))
      throw new SwarmException('observation_outside_sweep', 422)
    if (!survey.accepts(observation)) throw new SwarmException('invalid_archive_measurement', 422)
    return observation
  }

  async resetProjection(mission: string, trx: Trx) {
    await trx.from('neptune_matches').where({ mission }).delete()
  }

  projections(mission: string, trx: Trx) {
    // Reconciliation hints are disposable. Restore compares stable evidence only.
    return [
      trx
        .from('neptune_matches')
        .where({ mission })
        .select('oid', 'object_id', 'source')
        .orderBy('oid'),
    ]
  }

  async onPublished() {
    // Progress is derived from currently visible evidence, including retractions.
  }
}
