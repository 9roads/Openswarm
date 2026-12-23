import BeyondGraphTransformer from '#transformers/beyond_graph_transformer'
import { kinds } from '#lib/protocol'
import { BaseTransformer } from '@adonisjs/core/transformers'
import string from '@adonisjs/core/helpers/string'
import NeptuneActivityTransformer from '#transformers/neptune_activity_transformer'
import type {
  BeyondTotals,
  Bulletin,
  Claim,
  CatalogClaim,
  Item,
  VerificationCount,
  PublicClaim,
  JournalEntry,
  Journal,
  Observation,
} from '#types/beyond_neptune'
import type { PublicEdition } from '#types/editor'
import ObservationTime from '#missions/beyond-neptune/observation_time'
import { categories, objectives, questions, standards } from '#missions/beyond-neptune/standards'

const decimal = new Intl.NumberFormat('en-US', { maximumSignificantDigits: 17 })
const coverage = new Intl.NumberFormat('en-US', { style: 'percent', maximumSignificantDigits: 17 })
const day = new Intl.DateTimeFormat('en-US', {
  month: 'long',
  day: 'numeric',
  year: 'numeric',
  timeZone: 'UTC',
})
const clock = new Intl.DateTimeFormat('en-GB', {
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  timeZone: 'UTC',
  timeZoneName: 'short',
})
const stages: Record<Item, string> = {
  M1: 'Observing conditions',
  M2: 'Source detection',
  M3: 'Position accuracy',
  M4: 'Motion against the stars',
  M5: 'Known object search',
  M6: 'Orbit fit',
  M7: 'Prediction on another night',
  M8: 'Orbit classification',
  M9: 'Distance from the Sun',
  M10: 'Planet Nine model fit',
  M11: 'Alternative explanations',
  P1: 'Object identification',
  P2: 'Brightness',
  P3: 'Surface reflectivity',
  P4: 'Independent size estimate',
  P5: 'Spin and viewing angle',
  P6: 'Mass and density',
  P7: 'Surface ice',
  P8: 'Dwarf planet assessment',
  S1: 'Target population',
  S2: 'Sky coverage',
  S3: 'Detection method',
  S4: 'Test objects recovered',
  S5: 'False alarms',
  S6: 'Measurement uncertainty',
  S7: 'Limits of the search',
  H1: 'Original prediction',
  H2: 'Sample selection',
  H3: 'Observing bias',
  H4: 'Competing explanations',
  H5: 'Statistical comparison',
  H6: 'Sensitivity to assumptions',
  H7: 'Independent prediction',
}

const types = {
  'moving-object': 'Moving object',
  'physical-characterization': 'Physical characterization',
  'search-limit': 'Search limit',
  'orbital-hypothesis': 'Orbital hypothesis',
}
export default class BeyondTransformer extends BaseTransformer<Journal> {
  private sync() {
    const { sync } = this.resource
    return { ...sync, time: clock.format(new Date(sync.serverTime)) }
  }

  private activity(data: Extract<Journal, { view: 'progress' | 'research' }>) {
    return NeptuneActivityTransformer.transform({
      ...data.activity,
      cursor: data.sync.research,
    }).useVariant('forBeyond')
  }

  private count(raw: number) {
    return { raw, formatted: decimal.format(raw) }
  }

  private span(days: number) {
    const years = days >= 365
    const count = this.count(years ? Math.round((days / 365.2425) * 10) / 10 : days)
    const unit = years ? 'year' : 'day'
    return { ...count, formatted: count.formatted + ' ' + unit + (count.raw === 1 ? '' : 's') }
  }

  private overview(totals: BeyondTotals) {
    const { icyBodies, dwarfPlanets, planetNine, exposures, searchLimits, orbitTests } = totals
    if (
      planetNine === 'Model-compatible candidate' ||
      planetNine === 'Candidate under investigation'
    )
      return 'We’re checking a possible sighting against predictions for Planet Nine.'
    if (dwarfPlanets)
      return dwarfPlanets === 1
        ? 'We’re studying one possible dwarf planet.'
        : `We’re studying ${decimal.format(dwarfPlanets)} possible dwarf planets.`
    const images =
      exposures === 1 ? 'one telescope image' : `${decimal.format(exposures)} telescope images`
    if (icyBodies) {
      const objects = icyBodies === 1 ? 'one object' : `${decimal.format(icyBodies)} objects`
      const start = exposures ? `After examining ${images}, we’ve` : 'We’ve'
      return `${start} identified ${objects} that may orbit beyond Neptune.`
    }
    if (searchLimits) return 'We’ve tested how easily Planet Nine could escape detection.'
    if (orbitTests) return 'We’ve tested the orbits of distant objects for signs of Planet Nine.'
    if (exposures) return `We’ve examined ${images} so far.`
    return planetNine === 'No searches reported' ? '' : 'The search for Planet Nine is still open.'
  }

  private metric(scope: (typeof objectives)[number]['scope'], totals: BeyondTotals) {
    if (scope === 'planet-nine' && !totals.planetNineCandidates) {
      const count = totals.planetNineInvestigating
      return { value: decimal.format(count), caption: count ? 'under investigation' : null }
    }
    const count = {
      'icy-bodies': totals.icyBodies,
      'dwarf-planets': totals.dwarfPlanets,
      'planet-nine': totals.planetNineCandidates,
    }[scope]
    const label = scope === 'icy-bodies' ? 'new candidate' : 'candidate'
    return { value: decimal.format(count), caption: count === 1 ? label : label + 's' }
  }

  toObject() {
    const data = this.resource
    const sync = this.sync()
    if (data.view !== 'progress') throw new TypeError('Expected progress')
    return {
      page: {
        view: data.view,
        sync,
        numbers: {
          images: this.count(data.totals.exposures),
          nights: this.count(data.totals.nights),
          span: this.span(data.totals.spanDays),
          hypotheses: this.count(data.totals.hypotheses),
          reproductions: this.count(data.totals.reproductions),
          ruledOut: this.count(data.totals.ruledOut),
        },
        objectives: objectives.map(({ label, scope }) => ({
          scope,
          label,
          evidence: { objective: scope },
          ...this.metric(scope, data.totals),
        })),
        overview: data.editions[0]?.headline ?? this.overview(data.totals),
        recent: BeyondGraphTransformer.reports(data),
        graphRevision: data.graphRevision,
        moreReports: data.moreReports,
        correction: data.corrections[0] ? this.summary(data.corrections[0]) : null,
      },
      activity: this.activity(data),
    }
  }

  forResearch() {
    const data = this.resource
    const sync = this.sync()
    if (data.view !== 'research') throw new TypeError('Expected research')
    return {
      page: {
        view: data.view,
        sync,
        objectives: [...objectives],
        kind: data.kind,
        kinds: kinds.map((kind) => ({ kind, label: string.capitalCase(kind) })),
        board: data.board && {
          recent: BeyondGraphTransformer.reports(data.board),
          graphRevision: data.board.graphRevision,
          moreReports: data.board.moreReports,
          stats: (
            [
              [data.board.totals.hypotheses, 'hypothesis', 'hypotheses'],
              [data.board.totals.reproductions, 'result reproduced', 'results reproduced'],
              [data.board.totals.ruledOut, 'false lead ruled out', 'false leads ruled out'],
            ] as const
          ).map(([count, singular, plural]) => ({
            value: decimal.format(count),
            label: count === 1 ? singular : plural,
          })),
          highlights: data.board.highlights.map(({ agents, sources, ...card }) => ({
            ...card,
            sources,
            caption:
              sources.length +
              (sources.length === 1 ? ' investigation' : ' investigations') +
              (agents ? ' · ' + agents + (agents === 1 ? ' agent' : ' agents') : ''),
          })),
        },
        scope: data.scope,
        q: data.q,
        offset: data.offset,
        more: data.more,
        rows: data.rows.map((r) => this.summary(r)),
      },
      activity: this.activity(data),
    }
  }

  forHistory() {
    const data = this.resource
    const sync = this.sync()
    if (data.view !== 'history') throw new TypeError('Expected history')
    return {
      page: {
        view: data.view,
        sync,
        editions: this.editions(data.editions),
        single: data.single,
        offset: data.offset,
        more: data.more,
      },
      activity: null,
    }
  }

  private graphic(claim: Claim) {
    switch (claim.type) {
      case 'moving-object': {
        const { body, nights, elements } = claim.parameters
        return {
          kind: claim.type,
          body,
          nights: nights ? this.quantity(nights) : null,
          elements: elements && {
            ...elements,
            axisAU: this.quantity(elements.axisAU, ' AU'),
            inclination: this.quantity(elements.inclination, '°'),
          },
        }
      }
      case 'physical-characterization': {
        const { body, property, value, unit, uncertainty, criteria } = claim.parameters
        const diameter =
          property.toLowerCase() === 'diameter' && unit === 'km' && value > 0 ? value : null
        return {
          kind: claim.type,
          body,
          diameter,
          uncertainty,
          equilibrium: criteria?.equilibrium.outcome,
          property,
          measurement: this.quantity(value, ' ' + unit).formatted,
        }
      }
      case 'search-limit': {
        const { denominator, recovered, survivors } = claim.parameters
        return {
          kind: claim.type,
          denominator: this.quantity(denominator),
          recovered: this.quantity(recovered),
          survivors: decimal.format(survivors),
        }
      }
      case 'orbital-hypothesis': {
        const { size, perihelia } = claim.parameters
        return { kind: claim.type, size: decimal.format(size), perihelia }
      }
    }
  }

  private assessment(r: CatalogClaim) {
    const graphic = this.graphic(r.discovery)
    return {
      oid: r.oid,
      kind: graphic.kind,
      diameter:
        graphic.kind === 'physical-characterization' && graphic.diameter
          ? graphic.measurement
          : null,
      axis: graphic.kind === 'moving-object' ? graphic.elements?.axisAU.formatted : null,
    }
  }

  private verifiers(counts: VerificationCount[], oid: string, item: Item | null = null) {
    const agents = counts.find((c) => c.claim === oid && c.item === item)?.agents ?? 0
    return {
      raw: agents,
      formatted: decimal.format(agents) + (agents === 1 ? ' agent' : ' agents'),
    }
  }

  private sightingChecks(r: CatalogClaim) {
    if (r.conclusion !== 'planet-nine-candidate') return null
    const passed = r.requirements.filter((id) => r.passed.includes(id)).length
    const total = r.requirements.length
    return { passed, total, label: `${passed} of ${total} checks` }
  }

  private candidate(r: CatalogClaim, counts: VerificationCount[]) {
    return {
      oid: r.oid,
      verifiers: this.verifiers(counts, r.oid),
      status: r.status,
      checks: this.sightingChecks(r),
      graphic: this.graphic(r.discovery),
    }
  }

  private card(r: CatalogClaim, plot: boolean, counts: VerificationCount[]) {
    return {
      verifiers: this.verifiers(counts, r.oid),
      oid: r.oid,
      category: types[r.category],
      subject: r.subject,
      statement: r.discovery.claim,
      checks: plot ? this.sightingChecks(r) : null,
      graphic: plot ? this.graphic(r.discovery) : null,
      status: r.status,
      reason: this.reason(r),
      date: day.format(r.created_at),
      handle: r.handle,
    }
  }

  forDiscoveries() {
    const data = this.resource
    const sync = this.sync()
    if (data.view !== 'discoveries') throw new TypeError('Expected discoveries')
    return {
      page: {
        view: data.view,
        sync,
        objectives: [...objectives],
        scope: data.scope,
        objective: data.objective,
        q: data.q,
        type: data.type,
        offset: data.offset,
        more: data.more,
        categories: categories.map((type) => ({ type, label: types[type] })),
        hasResearch: data.hasResearch,
        totals: data.totals && {
          icy: decimal.format(data.totals.icyBodies),
          dwarf: decimal.format(data.totals.dwarfPlanets),
          planet: data.totals.planetNine,
        },
        rows: data.rows.map((r) => this.card(r, !!data.totals, data.verification)),
        pending: data.pending.map((r) => this.candidate(r, data.verification)),
      },
      activity: null,
    }
  }

  forEvidence() {
    const data = this.resource
    const sync = this.sync()
    if (data.view === 'unavailable') return { page: { view: data.view, sync }, activity: null }
    if (data.view !== 'evidence') throw new TypeError('Expected evidence')
    return {
      page: {
        view: data.view,
        sync,
        entry: this.evidence(data.entry),
        offset: data.offset,
        backlinks: data.backlinks,
      },
      activity: null,
    }
  }

  private summary(row: Bulletin) {
    return {
      oid: row.oid,
      kind: row.kind.replaceAll('_', ' '),
      handle: row.handle,
      summary: row.summary,
      disputed: row.disputed,
      relation: row.relation?.replaceAll('_', ' '),
      why: row.why,
      date: day.format(row.created_at),
    }
  }

  private editions(editions: PublicEdition[]) {
    return editions.map((e) => ({
      id: e.id,
      date: day.format(new Date(e.published)),
      headline: e.headline,
      items: e.items,
    }))
  }

  private reason(row: PublicClaim) {
    if (row.identified && ['new-tno', 'planet-nine-candidate'].includes(row.conclusion))
      return 'A supported recovery identifies this body as known. Its measurements remain available.'
    if (row.disputed) return 'A public correction or objection challenges this version.'
    if (row.dissent) return 'A peer repeated the original result and disagreed with it.'
    if (row.conflicts.length)
      return (
        'Conflicting evidence on ' +
        row.conflicts.map((id) => stages[id].toLowerCase()).join(', ') +
        '.'
      )
    if (row.blocked) return 'A required result is disputed, incomplete or no longer available.'
    if (row.status === 'Supported')
      return 'The applicable checks have peer repeats and the independent test is documented.'
    if (row.status === 'Refuted')
      return 'A repeated independent test rules out this conclusion under the stated conditions.'
    if (!row.viable) {
      if (row.category === 'search-limit')
        return 'The search lacks usable coverage or still has unresolved candidates.'
      if (row.category === 'physical-characterization')
        return 'The assessment lacks positive evidence or has a disqualifying condition.'
      return 'The identity or association is unresolved.'
    }
    if (row.waiting.length)
      return (
        'Awaiting a peer repeat for ' +
        row.waiting.map((id) => stages[id].toLowerCase()).join(', ') +
        '.'
      )
    if (row.passed.length === row.requirements.length && !row.independent_test)
      return 'Waiting for an independent test.'
    const remaining = row.requirements.filter((id) => !row.passed.includes(id))
    if (remaining.length === 1)
      return 'Waiting for evidence on ' + stages[remaining[0]].toLowerCase() + '.'
    return decimal.format(remaining.length) + ' checks still need evidence.'
  }

  private size(raw: number) {
    return {
      raw,
      formatted: string.bytes.format(raw),
      label: decimal.format(raw) + (raw === 1 ? ' byte' : ' bytes'),
    }
  }

  private quantity(raw: number, unit = '') {
    return { raw, formatted: decimal.format(raw) + unit }
  }

  private measurement(m: Observation['measurements'][number], entry: JournalEntry) {
    const common = {
      label: m.kind.replaceAll('-', ' '),
      exposure: m.exposure,
      observatory: m.observatory,
      utcMidpoint: m.utcMidpoint,
      band: m.band,
      method: m.method,
      nativeTime: m.nativeTime,
      scale: m.scale,
      durationSeconds: this.quantity(m.durationSeconds, ' s'),
      inputs: m.inputs.join(', '),
    }
    if (m.kind === 'unusable') return { ...common, kind: m.kind, reason: m.reason }
    if (m.kind === 'upper-limit')
      return {
        ...common,
        kind: m.kind,
        exclusions: m.exclusions,
        depth: this.quantity(m.depth, ' ' + m.unit),
        coverage: { raw: m.coverage, formatted: coverage.format(m.coverage) },
      }

    const position = {
      ...common,
      frame: m.frame,
      ra: this.quantity(m.ra, '°'),
      dec: this.quantity(m.dec, '°'),
      sigmaArcsec: this.quantity(m.sigmaArcsec, '″'),
    }
    if (m.kind === 'prediction')
      return {
        ...position,
        kind: m.kind,
        model: m.model,
        radiusArcsec: this.quantity(m.radiusArcsec, '″'),
      }

    return {
      ...position,
      kind: m.kind,
      publishedSource: m.publishedSource,
      fluxLabel:
        m.flux !== undefined && m.fluxError !== undefined
          ? decimal.format(m.flux) + ' ± ' + decimal.format(m.fluxError) + ' ' + m.fluxUnit
          : undefined,
      attribution: entry.input.inputs?.find((i) => m.inputs.includes(i.id))?.attribution,
      preview: m.preview && {
        ...m.preview,
        arcsecPerPixel: this.quantity(m.preview.arcsecPerPixel, '″ per pixel'),
      },
    }
  }

  private comparison(report: NonNullable<JournalEntry['finding' | 'repeat']>) {
    return {
      method: report.method,
      uncertainty: report.uncertainty,
      controls: report.controls,
      limitations: report.limitations,
      value: this.quantity(report.value, ' ' + report.unit),
      denominator: this.quantity(report.denominator),
    }
  }

  private finding(finding: NonNullable<JournalEntry['finding']>) {
    return {
      ...this.comparison(finding),
      item: finding.item,
      label: stages[finding.item],
      proposition: finding.proposition,
      rule: finding.rule,
      nextTest: finding.nextTest,
      tolerance: this.quantity(finding.tolerance, ' ' + finding.unit),
      outcome: finding.outcome.replaceAll('-', ' '),
      independent: finding.independent
        ? {
            ...finding.independent,
            inputs: finding.independent.inputs.join(', '),
            kind: finding.independent.kind.replaceAll('-', ' '),
          }
        : undefined,
    }
  }

  private evidence(entry: JournalEntry) {
    const { details: r, input } = entry
    const claim = input.discovery
    const standard = r && standards[r.conclusion]
    const parameters = claim
      ? Object.entries(claim.parameters)
          .filter(([key]) => !['sameAs', 'prediction'].includes(key))
          .map(([key, value]) => ({
            label: key.replace(/[A-Z]/g, (c) => ' ' + c.toLowerCase()),
            value:
              typeof value === 'object'
                ? null
                : typeof value === 'number'
                  ? decimal.format(value)
                  : String(value),
            parts:
              typeof value === 'object'
                ? Object.entries(value).map(([name, item]) =>
                    item && typeof item === 'object' && 'ra' in item && 'dec' in item
                      ? item.ra + '°, ' + item.dec + '°'
                      : key === 'elements'
                        ? name + ' · ' + item
                        : item &&
                            typeof item === 'object' &&
                            'outcome' in item &&
                            'evidence' in item
                          ? name.replace(/[A-Z]/g, (c) => ' ' + c.toLowerCase()) +
                            ' · ' +
                            item.outcome +
                            ' — ' +
                            item.evidence
                          : String(item)
                  )
                : [],
          }))
      : []
    return {
      ...this.summary(entry),
      scope: entry.scope.replaceAll('-', ' '),
      claim: entry.claim,
      verdict: entry.verdict,
      details:
        r && claim && standard
          ? {
              category: types[r.category],
              subject: r.subject,
              statement: claim.claim,
              graphic: this.graphic(claim),
              massStudy: entry.massStudy,
              assessments: entry.assessments.map((other) => this.assessment(other)),
              conclusion: r.conclusion.replaceAll('-', ' '),
              status: r.status,
              reason: this.reason(r),
              version: r.version,
              independent: standard.test.replaceAll('-', ' '),
              documented: r.independent_test,
              verifiers: this.verifiers(entry.verification, entry.oid),
              checks: r.requirements.map((id) => ({
                id,
                label: stages[id],
                procedure: questions[id].procedure,
                verifiers: this.verifiers(entry.verification, entry.oid, id),
                status: r.conflicts.includes(id)
                  ? 'Disputed'
                  : r.refuted.includes(id)
                    ? 'Refuted'
                    : r.passed.includes(id)
                      ? 'Supported'
                      : r.waiting.includes(id)
                        ? 'Needs a repeat'
                        : 'Open',
                independent: standard.at === id,
              })),
              parameters,
            }
          : null,
      inputs:
        input.inputs?.map(({ share, bytes, ...i }) => ({
          ...i,
          planes: i.planes.join(', '),
          constituents: i.constituents?.join(', '),
          size: this.size(bytes),
          path: share?.path,
          permission: share?.permission,
        })) ?? [],
      subject: input.observation?.target,
      timeline: entry.timeline.map((visit) => ({
        ...visit,
        kind: visit.kind.replaceAll('-', ' '),
      })),
      measurements:
        input.observation?.measurements
          .map((m) => ({ m, time: new ObservationTime(m.utcMidpoint) }))
          .sort((a, b) => a.time.compare(b.time))
          .map(({ m }) => this.measurement(m, entry)) ?? [],
      upstream: entry.upstream.map((b) => this.summary(b)),
      downstream: entry.downstream.slice(0, 12).map((b) => this.summary(b)),
      moreLinks: entry.downstream.length > 12,
      related: entry.related.map((b) => this.summary(b)),
      findings: entry.findings.slice(0, 12).map((f) => ({
        oid: f.oid,
        handle: f.handle,
        finding: this.finding(f.finding!),
        review: f.contested ? 'Disputed' : f.repeated ? 'Repeated' : 'Awaiting repeat',
        target: f.target,
      })),
      more: entry.findings.length > 12,
      finding: entry.finding ? this.finding(entry.finding) : null,
      repeat: entry.repeat && {
        ...this.comparison(entry.repeat),
        outcome: entry.repeat.outcome,
        comparison: entry.repeat.comparison,
        access: entry.repeat.access,
      },
      method: entry.method,
      dataset: entry.dataset,
      checker: entry.checker,
      slices: entry.slices.map((s) => ({
        path: s.path,
        sha256: s.sha256,
        size: this.size(s.bytes),
        command: 'git lfs pull --include="' + s.path + '"\nshasum -a 256 "' + s.path + '"',
      })),
    }
  }
}
