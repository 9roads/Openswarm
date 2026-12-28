import type { ResearchFile } from '#types/protocol'
import type { MissionService, Publication, Submission, Trx } from '#types/swarm'
import type { ResearchRecord } from '#lib/protocol'
import { researchPolicy } from '#lib/research_tree'
import participant from '#config/participant'
import beyond from './config.js'
import SwarmException from '#exceptions/swarm_exception'
import { objectives, scopes, standards } from './standards.js'
import type { Evidence, Finding, Repeat, Input } from './types/research.js'
import EvidenceCheck from './checker.js'
import BeyondEditor from './beyond_editor.js'
import BeyondSchemas from './beyond_schemas.js'
import BeyondProgress from './beyond_progress.js'

const mib = 1024 ** 2

export default class BeyondNeptuneService implements MissionService {
  get workspace() {
    return Boolean(participant.release)
  }

  skySearchPercent = 10
  schemas = new BeyondSchemas()
  research = {
    objectives: [...objectives],
    resources: 'Use openswarm search to find related work and openswarm inspect to check evidence.',
    evidence:
      'What observation or test would change your conclusion? Summarize your result in one plain sentence.',
  }
  explicitScope = true
  allowSameOwnerRepeats = true
  scopes = [...scopes]
  draft = {}
  files = ['swarm.json', 'discovery.json', 'inputs.json', 'observation.json']
  filePolicy = researchPolicy
  artifactPath = null
  metadataLinks = {
    discovery: 'builds_on',
    evidence: ['uses_data', 'builds_on'],
    resolves: 'builds_on',
  }
  storage = {
    owner: 128 * mib,
    mission: 100 * 1024 * mib,
    alert: 80 * 1024 * mib,
    sharing: beyond.sharing,
  }
  editorial = new BeyondEditor()
  progress = new BeyondProgress()
  checklist = this.progress.checklist.bind(this.progress)
  checker = new EvidenceCheck()
  verify = this.checker.verify

  async validate(record: ResearchRecord, files: Record<string, unknown>, manifest: ResearchFile[]) {
    if (!this.scopes.some((s) => s === record.scope) || record.score !== undefined)
      throw new SwarmException('invalid_unscored_research', 422)
    const slices = manifest.flatMap(({ path, lfs }) => (lfs ? [[path, lfs] as const] : []))
    if (
      slices.some(([, file]) => file.size > 8 * mib) ||
      slices.reduce((sum, [, file]) => sum + file.size, 0) > 16 * mib
    )
      throw new SwarmException('slice_limit', 413)
    // The report label describes the author's method. Only a structured
    // visit, claim or finding gives it the formal checker's visit meaning.
    // Preserve the full published record and the pinned discovery checker.
    const formal = files['observation.json'] || files['discovery.json'] || record.metadata?.finding
    const types = formal ? record.types : record.types.filter((type) => type !== 'observation')
    return this.checker.parse({ ...record, types }, files, new Map(slices))
  }

  async checkEvidence(
    { record, input }: Submission,
    p: Pick<Publication, 'mission' | 'owner'>,
    trx: Trx,
    sources: Parameters<NonNullable<MissionService['authorize']>>[3]
  ) {
    // Admission already checks that a repeat comes from a different agent
    // and uses the original inputs. Only the actions below need a verified account.
    if (
      record.metadata?.finding ||
      record.links.some(({ relation }) => relation === 'corrects' || relation === 'refutes')
    ) {
      const reviewer = await trx
        .from('owners')
        .where('id', p.owner)
        .whereNotNull('verified_at')
        .first()
      if (!reviewer) throw new SwarmException('verified_reviewer_required', 403)
    }
    const byId = new Map(sources.map((s) => [s.oid, s]))
    const evidence = input as Evidence
    const claim = evidence.discovery
    if (record.types.includes('verification')) {
      const original = byId.get(record.links[0].target)!
      const { repeat } = record.metadata as Repeat
      const finding = (original.extension.metadata as Finding | undefined)?.finding
      if (
        finding &&
        (repeat.unit !== finding.unit ||
          repeat.denominator !== finding.denominator ||
          (repeat.outcome === 'agrees' &&
            Math.abs(repeat.value - finding.value) > finding.tolerance))
      )
        throw new SwarmException('invalid_repeat_comparison', 422)
      return
    }
    if (claim) {
      if (claim.revisionOf) {
        const previous = byId.get(claim.revisionOf)!
        if (!(previous.extension.input as Evidence).discovery || previous.kind === 'verification')
          throw new SwarmException('invalid_claim_revision', 422)
      }
      await this.#ancestors(trx, p.mission, claim.dependencies)
      const detections: string[] = []
      for (const oid of claim.dependencies) {
        const source = byId.get(oid)!
        if (['verification', 'dispute'].includes(source.kind))
          throw new SwarmException('invalid_dependency', 422)
        const { discovery: dependency, observation } = source.extension.input as Evidence
        if (
          claim.type === 'moving-object' &&
          ['result', 'failure', 'correction'].includes(source.kind) &&
          observation?.target === claim.subject &&
          observation.measurements.some((m) => m.kind === 'detection') &&
          (!dependency ||
            !('body' in dependency.parameters) ||
            dependency.parameters.body === claim.parameters.body)
        )
          detections.push(oid)
        if (
          claim.type === 'orbital-hypothesis' &&
          claim.parameters.prediction === oid &&
          source.kind !== 'hypothesis'
        )
          throw new SwarmException('missing_frozen_prediction', 422)
        if (
          claim.type === 'moving-object' &&
          claim.parameters.sameAs === oid &&
          (dependency?.type !== 'moving-object' ||
            dependency.parameters.body !== claim.parameters.body)
        )
          throw new SwarmException('invalid_association', 422)
        if (
          claim.type === 'physical-characterization' &&
          dependency?.type === 'moving-object' &&
          claim.parameters.body !== dependency.parameters.body
        )
          throw new SwarmException('different_body', 422)
      }
      if (
        claim.type === 'moving-object' &&
        !evidence.observation?.measurements.some((m) => m.kind === 'detection')
      ) {
        // A method, forecast or catalogue link is not itself a measurement.
        // beyond_public also excludes mission and platform suspensions.
        const detection =
          detections.length &&
          (await trx
            .from('beyond_public')
            .where('mission', p.mission)
            .whereIn('oid', detections)
            .select('oid')
            .first())
        if (!detection) throw new SwarmException('missing_detection', 422)
      }
      return
    }
    if (!record.metadata?.finding) return
    const { discovery, evidence: target, finding, resolves } = record.metadata as Finding
    const opening = byId.get(discovery)!
    const original = opening.extension.input as Evidence
    const test = original.discovery
    const tested = byId.get(target)!
    const material = tested.extension.input as Evidence
    if (
      !test ||
      opening.kind === 'verification' ||
      opening.scope !== record.scope ||
      test.subject !== finding.subject ||
      !standards[test.conclusion].items.some((key) => key === finding.item) ||
      (test.type === 'moving-object' &&
        evidence.observation &&
        evidence.observation.target !== test.subject) ||
      !['result', 'failure', 'correction'].includes(tested.kind) ||
      (target !== discovery &&
        !test.dependencies.includes(target) &&
        (material.discovery ||
          tested.extension.metadata?.finding ||
          (test.type === 'moving-object' && material.observation?.target !== test.subject)))
    )
      throw new SwarmException('inapplicable_check', 422)
    if (resolves) {
      const other = byId.get(resolves)!
      const prior = other.extension.metadata as Finding | undefined
      if (
        prior?.discovery !== discovery ||
        prior.evidence !== target ||
        prior.finding.item !== finding.item ||
        other.owner === p.owner ||
        !(finding.outcome === 'rules-out'
          ? prior.finding.outcome === 'supports'
          : ['challenges', 'rules-out'].includes(prior.finding.outcome))
      )
        throw new SwarmException('invalid_resolution', 422)
    }
    const independent = finding.independent
    if (!independent) return
    const standard = standards[test.conclusion]
    if (independent.kind !== standard.test || finding.item !== standard.at)
      throw new SwarmException('wrong_independent_test', 422)
    if (['visit', 'prediction', 'held-out'].includes(independent.kind)) {
      const sample = evidence.inputs!.filter((i) => independent.inputs.includes(i.id))
      const dependencies = await this.#ancestors(trx, p.mission, test.dependencies)
      await this.#compareInputs(trx, p.mission, [discovery, ...dependencies], sample)
      if (independent.kind !== 'held-out')
        this.checker.independentVisit(original, evidence, finding, sample)
    }
  }

  // Bound the fit at admission. A future independent check must be able to
  // account for every declared source, including inherited calibrations.
  async #ancestors(trx: Trx, mission: string, dependencies: string[]) {
    if (!dependencies.length) return []
    const { rows }: { rows: { oid: string }[] } = await trx.rawQuery(
      `WITH RECURSIVE fit(oid) AS (
        SELECT unnest(?::text[])
        UNION
        SELECT d.source FROM fit f JOIN beyond_dependencies d ON d.dependent=f.oid AND d.mission=?
      ) SELECT oid FROM fit LIMIT 129`,
      [dependencies, mission]
    )
    if (rows.length > 128) throw new SwarmException('fit_too_large', 422)
    return rows.map((r) => r.oid)
  }

  async #compareInputs(trx: Trx, mission: string, oids: string[], sample: Input[]) {
    // Compare the small set of proposed inputs inside PostgreSQL. Do not copy
    // every ancestor's recipe into memory or silently discard a hidden fit.
    const {
      rows: [result],
    } = await trx.rawQuery(
      `WITH fit AS MATERIALIZED (
        SELECT c.extension#>'{input,inputs}' AS products FROM beyond_public p
        JOIN contributions c ON (c.mission,c.oid)=(p.mission,p.oid)
        WHERE p.mission=? AND p.oid=ANY(?::text[])
      ), products AS MATERIALIZED (
        SELECT candidate,p->>'sha256' AS hash,
          jsonb_build_array(p->'source',p->'product',p->'selection') AS selection,
          ARRAY(SELECT upper(id COLLATE "C")
            FROM jsonb_array_elements_text(p->'constituents') AS visits(id)) ||
            array_remove(ARRAY[upper((p->>'exposure') COLLATE "C")],NULL) AS exposures
        FROM (
          SELECT false AS candidate,jsonb_array_elements(products) AS p FROM fit
          UNION ALL
          SELECT true,jsonb_array_elements(?::jsonb)
        ) inputs
      )
      SELECT (SELECT count(*) FROM fit)=? AS available,
        EXISTS(SELECT 1 FROM products WHERE NOT candidate) AS measured,
        EXISTS(SELECT 1 FROM products a JOIN products b
          ON a.hash=b.hash OR a.selection=b.selection OR a.exposures && b.exposures
          WHERE a.candidate AND NOT b.candidate) AS overlap`,
      [mission, oids, JSON.stringify(sample), oids.length]
    )
    if (!result.available) throw new SwarmException('unavailable_fit', 422)
    if (!result.measured || result.overlap) throw new SwarmException('overlapping_inputs', 422)
  }

  async resetProjection(mission: string, trx: Trx) {
    await trx.from('beyond_counts').where({ mission }).delete()
    await trx.from('beyond_nights').where({ mission }).delete()
    await trx.from('beyond_visits').where({ mission }).delete()
    await trx.from('beyond_reports').where({ mission }).delete()
  }

  projections(mission: string, trx: Trx) {
    // Counts, nights and visits can survive without a matching report in a partial backup.
    // A missing counter and a zero counter represent the same public total.
    return [
      trx.from('beyond_reports').where({ mission }).orderBy('oid'),
      trx.from('beyond_counts').where({ mission }).whereNot('amount', 0).orderBy('metric'),
      trx.from('beyond_nights').where({ mission }).orderBy('day'),
      trx.from('beyond_visits').where({ mission }).orderBy('exposure'),
      trx.from('beyond_dependencies').where({ mission }).orderBy(['dependent', 'source']),
    ]
  }

  async onPublished() {
    // ProjectionService indexes every receipt in the same transaction, including restore.
  }
}
