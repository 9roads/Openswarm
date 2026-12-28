import PublicationTypes from '../../app/git/publication_types.js'
import { readFileSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import { digest } from '#lib/protocol'
import type { LfsObject } from '#types/protocol'
import type { ResearchRecord } from '#lib/protocol'
import SwarmException from '#exceptions/swarm_exception'
import type { Submission, Verdict } from '#types/swarm'
import { checkerDependencies } from './assets.js'
import { checklistVersions, standards } from './standards.js'
import ObservationTime from './observation_time.js'
import Exposure from './exposure.js'
import {
  claimValidator,
  findingValidator,
  inputsValidator,
  observationValidator,
  repeatValidator,
} from './records.js'
import type { Claim, Evidence, Input, Observation, Finding } from './types/research.js'
import catalogue from './sources.json' with { type: 'json' }

const checker = digest(
  ['checker.ts', ...checkerDependencies]
    .map((name) => digest(readFileSync(new URL('./' + name, import.meta.url))))
    .join(':')
)
const dataset = digest(JSON.stringify(catalogue))
const index = readFileSync(new URL('./catalogue.tsv', import.meta.url), 'utf8')
if (digest(index) !== catalogue.catalogue.index.sha256)
  throw new Error('Unverified catalogue index')
const indexed = new Map(
  index
    .trimEnd()
    .split('\n')
    .map((line) => {
      const [path, length, blob] = line.split('\t')
      return [path, { bytes: Number(length), providerChecksum: 'git-blob-sha1:' + blob }]
    })
)
const pins = [catalogue.catalogue, catalogue.decam, catalogue.population].flatMap((provider) =>
  Object.values(provider.products).map((product) => ({ provider, product }))
)

export default class EvidenceCheck {
  verify({ input, manifest }: Submission): Verdict {
    const { discovery, inputs, observation } = input as Evidence
    const methods = manifest
      ?.filter((file) => file.path.startsWith('research/'))
      .map((file) => [file.path, file.sha256])
    return {
      checker,
      dataset,
      outcome: 'unscored',
      measured: null,
      parameters: {
        protocol: 1,
        checklist: discovery ? (checklistVersions[discovery.conclusion] ?? 1) : 1,
      },
      evidence: {
        method: methods?.length ? digest(JSON.stringify(methods)) : null,
        inputs: inputs?.length ?? 0,
        visits: observation?.measurements.length ?? 0,
        checks: discovery ? standards[discovery.conclusion].items : [],
      },
    }
  }

  async parse(
    record: ResearchRecord,
    files: Record<string, unknown>,
    slices: Map<string, LfsObject>
  ): Promise<Evidence> {
    const kind = new PublicationTypes(record.types).role
    if (
      record.types.includes('observation') &&
      (!files['observation.json'] || !files['inputs.json'])
    )
      throw new SwarmException('observation_files_required', 422)
    if (
      files['observation.json'] &&
      kind !== 'verification' &&
      !record.types.includes('observation')
    )
      throw new SwarmException('observation_type_required', 422)
    const input: Evidence = {}
    if (files['inputs.json']) {
      const recipe = await inputsValidator.validate(files['inputs.json'])
      if (!isDeepStrictEqual(recipe, files['inputs.json']))
        throw new SwarmException('invalid_inputs', 422)
      // Each declared slice consumes exactly one validated Git LFS pointer.
      input.inputs = recipe.inputs.map((row): Input => {
        if (!('share' in row)) return row
        const pointer = slices.get(row.share.path)
        if (!pointer) throw new SwarmException('unmatched_slice', 422)
        slices.delete(row.share.path)
        return { ...row, bytes: pointer.size, sha256: pointer.oid }
      })
      for (const row of input.inputs) this.#checkProduct(row)
    }
    if (slices.size) throw new SwarmException('unmatched_slice', 422)
    if (files['observation.json']) {
      const observations = await observationValidator.validate(files['observation.json'])
      if (!isDeepStrictEqual(observations, files['observation.json']))
        throw new SwarmException('invalid_observation', 422)
      this.#measurements(observations, input.inputs ?? [])
      input.observation = observations
    }
    if (files['discovery.json']) {
      const discovery = await claimValidator.validate(files['discovery.json'])
      if (!isDeepStrictEqual(discovery, files['discovery.json']))
        throw new SwarmException('invalid_claim', 422)
      this.#claim(discovery, input, record.scope)
      input.discovery = discovery
    }
    const { metadata, links } = record
    if (kind === 'verification') {
      const report = await repeatValidator.validate(metadata ?? {})
      const { repeat } = report
      if (
        links.length !== 1 ||
        !isDeepStrictEqual(report, metadata) ||
        (repeat.outcome !== 'inconclusive' &&
          (repeat.controls !== 'passed' || repeat.access === 'unavailable'))
      )
        throw new SwarmException('invalid_repeat', 422)
      return input
    }
    const linked = (target: string, relation: string) =>
      links.some((l) => l.target === target && l.relation === relation)
    const claim = input.discovery
    if (claim) {
      if (
        !['result', 'correction'].includes(kind) ||
        metadata ||
        (kind === 'correction') !== Boolean(claim.revisionOf) ||
        (claim.revisionOf && !linked(claim.revisionOf, 'corrects')) ||
        claim.dependencies.some((oid) => !linked(oid, 'uses_data')) ||
        (claim.revisionOf && claim.dependencies.includes(claim.revisionOf))
      )
        throw new SwarmException('invalid_claim_links', 422)
    }
    if (
      metadata &&
      ['finding', 'discovery', 'evidence', 'resolves'].some((key) => Object.hasOwn(metadata, key))
    ) {
      const report = await findingValidator.validate(metadata)
      if (
        !isDeepStrictEqual(report, metadata) ||
        !['result', 'failure'].includes(kind) ||
        !linked(report.discovery, 'builds_on') ||
        (report.evidence !== report.discovery && !linked(report.evidence, 'uses_data')) ||
        (report.resolves &&
          (!linked(report.resolves, 'builds_on') ||
            !['supports', 'rules-out'].includes(report.finding.outcome))) ||
        (report.finding.outcome === 'rules-out' && !report.finding.independent) ||
        (report.finding.controls !== 'passed' && report.finding.outcome !== 'inconclusive') ||
        report.finding.independent?.inputs.some((id) => !input.inputs?.some((i) => i.id === id))
      )
        throw new SwarmException('invalid_finding', 422)
    } else if (metadata?.repeat !== undefined) {
      throw new SwarmException('invalid_repeat', 422)
    }
    return input
  }

  // Use one site, epoch, frame and preregistered search radius. A longitude
  // difference alone would reject valid matches near the wrap and the poles.
  independentVisit(
    original: Evidence,
    report: Evidence,
    finding: Finding['finding'],
    sample: Input[]
  ) {
    const measurements = report.observation?.measurements ?? []
    let outside = false
    for (const observed of measurements) {
      if (
        observed.kind !== 'detection' ||
        !sample.some((i) => i.exposure === observed.exposure && observed.inputs.includes(i.id))
      )
        continue
      const midpoint = new ObservationTime(observed.utcMidpoint)
      const visit = new Exposure(observed, report.inputs ?? [])
      const predicted = original.observation?.measurements.find(
        (m) =>
          m.kind === 'prediction' &&
          visit.matches(m) &&
          new ObservationTime(m.utcMidpoint).compare(midpoint) === 0 &&
          m.band === observed.band &&
          m.durationSeconds === observed.durationSeconds
      )
      if (predicted?.kind !== 'prediction' || predicted.frame !== observed.frame) continue
      const rad = Math.PI / 180
      const hav = (degrees: number) => Math.sin((rad * degrees) / 2) ** 2
      const distance =
        hav(predicted.dec - observed.dec) +
        Math.cos(predicted.dec * rad) *
          Math.cos(observed.dec * rad) *
          hav(predicted.ra - observed.ra)
      const separation = (2 * Math.asin(Math.sqrt(Math.min(1, distance))) * 3600) / rad
      if (finding.outcome !== 'rules-out') {
        if (finding.outcome !== 'supports' || separation <= predicted.radiusArcsec) return
        continue
      }
      // A matched detection inside the predicted region contradicts a decisive miss.
      if (separation <= predicted.radiusArcsec)
        throw new SwarmException('contradictory_prediction_result', 422)
      outside = true
    }
    if (!outside) throw new SwarmException('missing_independent_visit', 422)
  }

  #checkProduct(row: Input) {
    if ([row.source, row.product, row.release].some((v) => /:\/\/|[?&#]/.test(v)))
      throw new SwarmException('expected_product_id', 422)
    if (
      row.source === catalogue.decam.source &&
      [row.exposure, ...(row.constituents ?? [])].some((id) => id && !/^(?:0|[1-9]\d*)$/.test(id))
    )
      throw new SwarmException('invalid_detector_product', 422)
    const pin = pins.find(
      ({ provider, product }) =>
        provider.source === row.source &&
        provider.release === row.release &&
        product.product === row.product
    )
    if (!pin) {
      if (row.tool !== 'openswarm-archive-v1') return
      const file = indexed.get(row.product)
      if (
        !file ||
        row.source !== catalogue.catalogue.source ||
        row.release !== catalogue.catalogue.release ||
        row.attribution !== catalogue.catalogue.attribution ||
        row.terms !== catalogue.catalogue.terms ||
        row.bytes !== file.bytes ||
        row.providerChecksum !== file.providerChecksum
      )
        throw new SwarmException('unknown_pinned_input', 422)
      this.#wholeProduct(row)
      return
    }
    const { product, provider } = pin
    if (row.tool === 'openswarm-archive-v1') {
      if (
        row.attribution !== provider.attribution ||
        row.terms !== provider.terms ||
        ('providerChecksum' in product && product.providerChecksum !== row.providerChecksum)
      )
        throw new SwarmException('invalid_attribution', 422)
      if (!('plane' in product)) this.#wholeProduct(row)
    }
    if ('plane' in product) {
      const selection = `extn=${product.extension} ICRS ${product.ra},${product.dec} deg square width ${product.width} deg`
      if (row.selection !== selection && row.tool !== 'openswarm-archive-v1') return
      if (
        row.selection !== selection ||
        row.exposure !== product.exposure ||
        row.detector !== product.detector ||
        row.reduction !== provider.release ||
        row.providerChecksum !== product.providerChecksum ||
        !isDeepStrictEqual(row.planes, [product.plane])
      )
        throw new SwarmException('invalid_detector_product', 422)
    }
    if (product.sha256 !== row.sha256 || product.bytes !== row.bytes)
      throw new SwarmException('changed_archive_input', 422)
  }

  #wholeProduct(row: Input) {
    const plane = row.product.endsWith('.json') ? 'record' : 'table'
    if (
      row.transform !== 'none' ||
      row.selection !== 'complete ' + plane ||
      !isDeepStrictEqual(row.planes, [plane])
    )
      throw new SwarmException('invalid_catalogue_selection', 422)
  }

  #measurements(observation: Observation, inputs: Input[]) {
    const exposures = new Set<string>()
    const observed = new Set<string>()
    for (const visit of observation.measurements) {
      const exposure = new Exposure(visit, inputs)
      if (!exposure.validSite) throw new SwarmException('invalid_observation_site', 422)
      if (exposures.has(exposure.key)) throw new SwarmException('duplicate_exposure', 422)
      exposures.add(exposure.key)
      const products = visit.inputs.map((id) => inputs.find((i) => i.id === id))
      if (
        products.some((p) => !p) ||
        (visit.kind !== 'prediction' &&
          (products.some((p) => p?.exposure && p.exposure !== visit.exposure) ||
            !products.some((p) => p?.exposure === visit.exposure)))
      )
        throw new SwarmException('invalid_observation_source', 422)
      // Different observatories may use the same local exposure number.
      // The exact same image under a second site label is still one visit.
      // A forecast can reuse fit inputs. Calibration files need no visit ID.
      if (visit.kind !== 'prediction') {
        const frames = new Set(
          products.flatMap((p) => (p?.exposure ? [exposure.frameKey(p.sha256)] : []))
        )
        for (const frame of frames) {
          if (observed.has(frame)) throw new SwarmException('duplicate_exposure', 422)
          observed.add(frame)
        }
      }
      if ('ra' in visit && visit.ra >= 360) throw new SwarmException('invalid_longitude', 422)
      if (visit.kind !== 'detection') continue
      if (
        (visit.flux !== undefined) !== (visit.fluxError !== undefined) ||
        (visit.flux !== undefined) !== (visit.fluxUnit !== undefined)
      )
        throw new SwarmException('incomplete_photometry', 422)
    }
  }

  #claim(claim: Claim, input: Evidence, scope: string) {
    if (!input.inputs?.length && !claim.dependencies.length)
      throw new SwarmException('missing_evidence', 422)
    const { conclusion } = claim
    if (claim.type === 'moving-object') {
      const track = claim.parameters
      if (
        (input.observation && input.observation.target !== claim.subject) ||
        (track.association === 'alias') !== Boolean(track.sameAs) ||
        (track.sameAs && !claim.dependencies.includes(track.sameAs)) ||
        (track.origin === 'blind' && !track.falseAlarm) ||
        (track.match !== 'unresolved' && (!track.catalogue || !track.checkedOn)) ||
        (!input.observation?.measurements.some((v) => v.kind === 'detection') &&
          !claim.dependencies.length) ||
        (conclusion !== 'position' && !track.orbit) ||
        (conclusion === 'new-tno' && (track.match === 'known' || !track.transNeptunian)) ||
        (['distant-mover', 'planet-nine-candidate'].includes(conclusion) &&
          (!track.model || !track.alternatives || !track.nextPosition)) ||
        (conclusion === 'planet-nine-candidate' && scope !== 'planet-nine')
      )
        throw new SwarmException('invalid_track', 422)
      return
    }
    if (claim.type === 'physical-characterization') {
      if (
        ((conclusion === 'mass' ||
          /^(?:system |dynamical )?mass$/i.test(claim.parameters.property)) &&
          (conclusion !== 'mass' || !claim.parameters.massEvidence)) ||
        (conclusion === 'dwarf-candidate' &&
          (!claim.parameters.criteria || !claim.parameters.component))
      )
        throw new SwarmException('incomplete_physical_evidence', 422)
      return
    }
    if (claim.type === 'search-limit') {
      const s = claim.parameters
      if (
        s.start > s.end ||
        s.recovered > s.usable ||
        s.usable > s.denominator ||
        (!s.weighting && Math.abs(s.recovered / s.denominator - s.efficiency) > 1e-6) ||
        (s.recovered === 0 && s.efficiency !== 0)
      )
        throw new SwarmException('invalid_search_limit', 422)
      return
    }
    if (
      (conclusion !== 'pattern' && !claim.parameters.selection) ||
      (conclusion === 'prediction' &&
        (!claim.parameters.prediction || !claim.dependencies.includes(claim.parameters.prediction)))
    )
      throw new SwarmException('missing_selection_or_prediction', 422)
  }
}
