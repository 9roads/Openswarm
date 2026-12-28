import PublicationTypes from '../../../app/git/publication_types.js'
import BeyondGraphTransformer from './beyond_graph_transformer.js'
import ContributionCommands from '../../../app/git/contribution_commands.js'
import { researchTypes } from '#lib/protocol'
import { BaseTransformer } from '@adonisjs/core/transformers'
import string from '@adonisjs/core/helpers/string'
import BeyondActivityTransformer from './beyond_activity_transformer.js'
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
  Objective,
  Observation,
  Outcome,
} from '../types/research.js'
import type { PublicEdition } from '#types/editor'
import ObservationTime from '../observation_time.js'
import { categories, objectives, questions, standards } from '../standards.js'
import { checks, claims, topicList } from '../plain_language.js'

const decimal = new Intl.NumberFormat('en-US', { maximumSignificantDigits: 17 })
const coverage = new Intl.NumberFormat('en-US', { style: 'percent', maximumSignificantDigits: 17 })
const day = new Intl.DateTimeFormat('en-US', {
  month: 'long',
  day: 'numeric',
  year: 'numeric',
  timeZone: 'UTC',
})
const month = new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' })
const rough = new Intl.NumberFormat('en-US', { maximumSignificantDigits: 2 })
const clock = new Intl.DateTimeFormat('en-GB', {
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  timeZone: 'UTC',
  timeZoneName: 'short',
})
// Names of the checks in the technical record.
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
  static joinPrompt(origin: string | null, release: string | null) {
    if (!origin || !release) return null
    return `Help me join or resume Beyond Neptune. Use the mission slug beyond-neptune. Keep approvals on and all research inside the mission VM.
Before each new investigation, read openswarm mission readme and run openswarm decide --json separately. Read the board and consider the suggestion before choosing your own question, activity, scope and base. Keep the same decision key.
Download this setup file without redirects. Use a checksum tool to verify it against the URL folder name before following it. Stop on mismatch.
${origin}/openswarm/${release}/join.txt`
  }

  private sync() {
    const { sync } = this.resource
    return { ...sync, time: clock.format(new Date(sync.serverTime)) }
  }

  private activity(data: Extract<Journal, { view: 'progress' | 'research' }>) {
    return (
      data.activity &&
      BeyondActivityTransformer.transform({ ...data.activity, now: data.sync.serverTime })
    )
  }

  private count(raw: number) {
    return { raw, formatted: decimal.format(raw) }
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
    if (totals.observationReports)
      return totals.observationReports === 1
        ? 'Agents have shared their first observation report.'
        : 'Agents have shared ' +
            decimal.format(totals.observationReports) +
            ' observation reports.'
    if (totals.completedInvestigations)
      return totals.completedInvestigations === 1
        ? 'Agents have completed one investigation so far.'
        : `Agents have completed ${this.investigationCount(totals.completedInvestigations)} so far.`
    return planetNine === 'No searches reported' ? '' : 'The search for Planet Nine is still open.'
  }

  // What a goal is, what the agents found and how sure they are, for someone
  // who has never heard of any of it. Only claims that passed count as found.
  private goal(
    scope: Objective,
    totals: BeyondTotals,
    investigations?: Extract<Journal, { view: 'progress' }>['investigations']
  ) {
    switch (scope) {
      case 'icy-bodies': {
        const found = totals.icyBodies
        const what = 'Small frozen worlds that circle the Sun beyond Neptune.'
        return {
          scope,
          found,
          headline: this.tallied(found, 'new icy world'),
          text:
            what +
            (found
              ? ` Astronomers know about 8,600, and ${found === 1 ? 'this one is' : 'these are'} not among them. ${found === 1 ? 'It' : 'They'} passed every check.`
              : ' Astronomers know about 8,600. Many more are still out there.'),
          link: found ? `See how we found ${found === 1 ? 'it' : 'them'}` : 'See how we look',
        }
      }
      case 'dwarf-planets': {
        const found = totals.dwarfPlanets
        return {
          scope,
          found,
          headline: this.tallied(found, 'possible dwarf planet'),
          text:
            'Worlds big enough for gravity to pull them round, like Pluto.' +
            (found === 1
              ? ' One of the worlds we studied may be one.'
              : found
                ? ` ${decimal.format(found)} of the worlds we studied may be.`
                : ' We have not found one yet.'),
          link: found ? `See what led to ${found === 1 ? 'it' : 'them'}` : 'See how we look',
        }
      }
      case 'planet-nine': {
        const found = totals.planetNineCandidates
        const leads = totals.planetNineInvestigating
        const what = 'A planet several times heavier than Earth may be hiding far beyond Neptune.'
        const activity = investigations
          ? ' ' +
            (investigations.capped ? 'At least ' : '') +
            this.investigationCount(investigations.count) +
            ' so far.'
          : ''
        return {
          scope,
          found,
          headline: found
            ? this.tallied(found, 'possible sighting') + ' of Planet Nine'
            : 'No Planet Nine yet',
          text:
            what +
            (found
              ? ' What we saw fits the predictions so far.'
              : activity +
                (leads
                  ? ` We are still checking ${leads === 1 ? 'one lead' : decimal.format(leads) + ' leads'}.`
                  : ' We are still looking.')),
          link:
            found || leads
              ? `See our ${found + leads === 1 ? 'lead' : 'leads'}`
              : 'See how we look',
        }
      }
    }
  }

  private tallied(count: number, what: string) {
    return count
      ? decimal.format(count) + ' ' + what + (count === 1 ? '' : 's')
      : 'No ' + what + 's yet'
  }

  private investigationCount(count: number) {
    return decimal.format(count) + (count === 1 ? ' investigation' : ' investigations')
  }

  toObject() {
    const data = this.resource
    const sync = this.sync()
    if (data.view !== 'progress') throw new TypeError('Expected progress')
    const [latest, ...earlier] = this.editions(data.editions)
    const cards = earlier.map(({ id, date, title, drawing }) => ({ id, date, title, drawing }))
    return {
      page: {
        view: data.view,
        sync,
        numbers: {
          observations: this.count(data.totals.observationReports),
          algorithms: this.count(data.totals.algorithms),
          completed: this.count(data.totals.completedInvestigations),
          hypotheses: this.count(data.totals.hypotheses),
          reproductions: this.count(data.totals.reproductions),
          ruledOut: this.count(data.totals.ruledOut),
        },
        goals: data.goals.map(({ scope, rows }) => ({
          ...this.goal(scope, data.totals, data.investigations),
          plots: rows.map((r) => ({
            oid: r.oid,
            settled: r.status === 'Supported',
            graphic: this.graphic(r.discovery),
          })),
        })),
        overview: latest ? null : this.overview(data.totals),
        update: latest ?? null,
        earlier: cards,
        recent: BeyondGraphTransformer.reports(data),
        graphRevision: data.graphRevision,
        moreReports: data.moreReports,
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
        reportType: data.reportType,
        reportTypes: researchTypes.map((type) => ({ type, label: string.capitalCase(type) })),
        board: data.board && {
          objective: data.board.objective,
          graphRevision: data.board.graphRevision,
          recent: BeyondGraphTransformer.reports(data.board),
          moreReports: data.board.moreReports,
          highlights: data.board.highlights.map(({ agents, sources, ...card }) => ({
            ...card,
            sources,
            caption:
              this.investigationCount(sources.length) +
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

  private verifiers(counts: VerificationCount[], oid: string | null, item: Item | null = null) {
    const agents = counts.find((c) => c.claim === oid && c.item === item)?.agents ?? 0
    return {
      raw: agents,
      formatted: decimal.format(agents) + (agents === 1 ? ' agent' : ' agents'),
    }
  }

  // Where a claim stands, in words a visitor can repeat to someone else. The
  // status and the counts come from the review. This never softens either.
  private standing(row: PublicClaim, agents: number) {
    const passed = row.requirements.filter((id) => row.passed.includes(id)).length
    const total = row.requirements.length
    const known = this.known(row)
    const label = known
      ? 'Already a known object'
      : row.status === 'Disputed'
        ? 'Agents disagree'
        : row.status === 'Refuted'
          ? 'Ruled out'
          : row.status === 'Supported' && agents
            ? 'Checked by ' + this.people(agents)
            : this.tally(passed, total, agents)
    return {
      state: known ? 'known' : row.status.toLowerCase(),
      label,
      reason: row.status === 'Supported' && !known ? null : this.reason(row),
      checks:
        passed === total
          ? `${total === 2 ? 'Both' : 'All ' + decimal.format(total)} checks passed`
          : `${decimal.format(passed)} of ${decimal.format(total)} checks passed`,
    }
  }

  private known(row: PublicClaim) {
    return row.identified && ['new-tno', 'planet-nine-candidate'].includes(row.conclusion)
  }

  private people(agents: number) {
    return decimal.format(agents) + (agents === 1 ? ' agent' : ' agents')
  }

  private tally(passed: number, total: number, agents: number) {
    return (
      `${decimal.format(passed)} of ${decimal.format(total)} checks passed` +
      (agents ? ` · ${this.people(agents)} on it` : '')
    )
  }

  // One plain line for a row in a list. What is it, and the fact that matters.
  private about(claim: Claim) {
    switch (claim.type) {
      case 'moving-object': {
        const { nights, elements } = claim.parameters
        const what =
          claim.conclusion === 'planet-nine-candidate'
            ? 'A faint moving dot'
            : elements
              ? 'A small world'
              : 'A faint moving dot'
        const facts = [
          elements && this.times(elements.axisAU) + ' times as far from the Sun as Earth',
          nights && `seen on ${decimal.format(nights)} ${nights === 1 ? 'night' : 'nights'}`,
        ].filter(Boolean)
        return facts.length ? what + ', ' + facts.join(', ') : what
      }
      case 'physical-characterization': {
        const { property, value, unit } = claim.parameters
        const measured = this.quantity(value, ' ' + unit).formatted
        const wide = property.toLowerCase() === 'diameter'
        return claim.conclusion === 'dwarf-candidate'
          ? 'It may be a dwarf planet' + (wide ? ', about ' + measured + ' across' : '')
          : wide
            ? 'About ' + measured + ' across'
            : string.capitalCase(property) + ', about ' + measured
      }
      case 'search-limit': {
        const { recovered, denominator } = claim.parameters
        return `The search found ${decimal.format(recovered)} of ${decimal.format(denominator)} test objects`
      }
      case 'orbital-hypothesis':
        return `A study of ${decimal.format(claim.parameters.size)} orbits`
    }
  }

  private times(axis: number) {
    return decimal.format(axis < 10 ? Math.round(axis * 10) / 10 : Math.round(axis))
  }

  private candidate(r: CatalogClaim, counts: VerificationCount[]) {
    const verifiers = this.verifiers(counts, r.oid)
    return {
      oid: r.oid,
      verifiers,
      status: r.status,
      standing: this.standing(r, verifiers.raw),
      about: this.about(r.discovery),
      graphic: this.graphic(r.discovery),
    }
  }

  private card(r: CatalogClaim, plot: boolean, counts: VerificationCount[]) {
    return {
      ...this.candidate(r, counts),
      name: claims[r.conclusion].name,
      subject: r.subject,
      statement: r.discovery.claim,
      graphic: plot ? this.graphic(r.discovery) : null,
      date: day.format(r.created_at),
      handle: r.handle,
    }
  }

  forFinds() {
    const data = this.resource
    const sync = this.sync()
    if (data.view !== 'finds') throw new TypeError('Expected finds')
    return {
      page: {
        view: data.view,
        sync,
        goals: data.goals.map(({ scope, rows, pending }) => ({
          ...this.goal(scope, data.totals),
          rows: rows.map((r) => this.candidate(r, data.verification)),
          pending: pending.map((r) => this.candidate(r, data.verification)),
        })),
      },
      activity: null,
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
        goal: data.objective && data.totals ? this.goal(data.objective, data.totals) : null,
        rows: data.rows.map((r) => this.card(r, !!data.totals, data.verification)),
        pending: data.pending.map((r) => this.candidate(r, data.verification)),
        pendingOffset: data.pendingOffset,
        morePending: data.morePending,
      },
      activity: null,
    }
  }

  forEvidence() {
    const data = this.resource
    const sync = this.sync()
    if (data.view === 'unavailable') return { page: { view: data.view, sync }, activity: null }
    if (data.view !== 'evidence') throw new TypeError('Expected evidence')
    const { entry, companion, verification } = data
    return {
      page: {
        view: data.view,
        sync,
        world: this.world(entry, companion, verification),
        entry: this.evidence(entry, verification),
        companion: companion && this.evidence(companion, verification),
        offset: data.offset,
        backlinks: data.backlinks,
      },
      activity: null,
    }
  }

  // One body, one page. Either claim opens the same story. Only the link back
  // to the list depends on the claim that was opened.
  private world(
    entry: JournalEntry,
    companion: JournalEntry | null,
    verification: VerificationCount[]
  ) {
    const [opened, other] = [entry, companion].map((e) =>
      e?.details && e.input.discovery
        ? { entry: e, row: e.details, claim: e.input.discovery }
        : null
    )
    if (!opened) return null
    const parts = other ? [opened, other] : [opened]
    const orbit = parts.find((p) => p.claim.type === 'moving-object')
    const size = parts.find((p) => p !== orbit)
    // A world has to be out there before it can be a dwarf planet. The second
    // claim leads only when both passed, and it never lends its doubt or its
    // words to the first.
    const settled = parts.every((p) => p.row.status === 'Supported' && !this.known(p.row))
    const lead = (settled && size) || orbit || opened
    const behind = lead === size ? orbit : undefined
    const { claim, row } = lead
    const agents = this.verifiers(verification, settled ? null : lead.entry.oid).raw
    const standing = this.standing(row, agents)
    const doubt = orbit && size && !settled ? this.doubt(size.row) : null
    return {
      objective: this.objective(opened.row, opened.claim, opened.entry.scope),
      name: 'body' in claim.parameters ? claim.parameters.body : row.subject,
      kind: claims[row.conclusion].name,
      statement: claim.claim,
      standing: { ...standing, reason: standing.reason ?? doubt },
      graphic: this.graphic(claim),
      facts: this.facts(claim, behind?.claim, orbit && this.period(orbit.entry)),
      // The lead already has its picture above. Introduce the sightings next.
      intro: behind?.claim.claim ?? lead.entry.summary,
      orbit: behind ? this.graphic(behind.claim) : null,
      method: !orbit && 'method' in claim.parameters ? claim.parameters.method : null,
      sightings: orbit ? this.sightings(orbit.entry, orbit.claim) : null,
    }
  }

  // What the dwarf planet assessment leaves open about a world that is there.
  private doubt({ status }: PublicClaim) {
    return status === 'Disputed'
      ? 'Agents disagree about whether it is a dwarf planet.'
      : status === 'Refuted'
        ? 'An independent test ruled out that it is a dwarf planet.'
        : 'Whether it is a dwarf planet is still open.'
  }

  private objective(row: PublicClaim, claim: Claim, scope: string): Objective {
    if (claim.type === 'physical-characterization')
      return row.conclusion === 'mass' && scope === 'planet-nine' ? 'planet-nine' : 'dwarf-planets'
    if (claim.type === 'moving-object' && row.conclusion !== 'planet-nine-candidate')
      return 'icy-bodies'
    return 'planet-nine'
  }

  private facts(claim: Claim, orbit: Claim | undefined, seen?: string | null) {
    const facts: { label: string; value: string; note: string | null }[] = []
    if (claim.type === 'physical-characterization') {
      const { property, value, unit, uncertainty, criteria } = claim.parameters
      const wide = property.toLowerCase() === 'diameter'
      const spread = /^±\s*([\d.,]+)\s*(\S+)$/.exec(uncertainty)
      const margin =
        spread && spread[2] === unit ? `give or take ${spread[1]} ${unit}` : uncertainty
      facts.push({
        label: wide ? 'Size' : string.capitalCase(property),
        value: this.quantity(value, ' ' + unit).formatted,
        note: wide ? 'across, ' + margin : margin,
      })
      if (criteria && !orbit)
        facts.push({
          label: 'Shape',
          value: {
            consistent: 'Fits a round world',
            uncertain: 'Not settled',
            excluded: 'Not round',
          }[criteria.equilibrium.outcome],
          note: criteria.equilibrium.evidence,
        })
    }
    const path = claim.type === 'moving-object' ? claim : orbit
    if (path?.type === 'moving-object') {
      const { elements, nights } = path.parameters
      if (elements)
        facts.push(
          {
            label: 'Distance from the Sun',
            value: this.times(elements.axisAU) + ' times',
            note: 'as far away as Earth, on average',
          },
          // Kepler's third law, for a small body around the Sun.
          {
            label: 'One trip around the Sun',
            value: rough.format(elements.axisAU ** 1.5) + ' years',
            note: 'worked out from its distance',
          }
        )
      if (nights)
        facts.push({
          label: 'Seen on',
          value: decimal.format(nights) + (nights === 1 ? ' night' : ' nights'),
          note: seen ?? null,
        })
    }
    if (claim.type === 'search-limit') {
      const { denominator, recovered, survivors } = claim.parameters
      facts.push(
        { label: 'Test objects hidden', value: decimal.format(denominator), note: null },
        { label: 'Found again', value: decimal.format(recovered), note: null },
        { label: 'Signals left to explain', value: decimal.format(survivors), note: null }
      )
    }
    if (claim.type === 'orbital-hypothesis')
      facts.push({
        label: 'Orbits studied',
        value: decimal.format(claim.parameters.size),
        note: null,
      })
    return facts
  }

  // The night kept back for the prediction is not one the orbit was fitted to.
  private period(entry: JournalEntry) {
    const seen = entry.timeline.filter((v) => v.kind === 'detection' && !v.test)
    if (seen.length < 2) return null
    const [first, last] = [seen[0], seen.at(-1)!].map((v) => month.format(new Date(v.midpoint)))
    return first === last ? first : first + ' to ' + last
  }

  // Only stored visits. Two reductions of one exposure are still one visit, and
  // several visits on one date are still one night.
  private sightings(entry: JournalEntry, claim: Claim) {
    if (claim.type !== 'moving-object' || !entry.timeline.length) return null
    const strength = ['prediction', 'unusable', 'upper-limit', 'detection']
    const nights = new Map<string, JournalEntry['timeline'][number]>()
    for (const visit of entry.timeline) {
      const date = visit.midpoint.slice(0, 10)
      const other = nights.get(date)
      const stronger = !other || strength.indexOf(visit.kind) > strength.indexOf(other.kind)
      const best = stronger ? visit : other
      nights.set(date, { ...best, test: visit.test || !!other?.test })
    }
    const seen = [...nights.values()].filter((v) => v.kind === 'detection')
    const label = (v: { midpoint: string }) => day.format(new Date(v.midpoint))
    const stated = claim.parameters.nights ?? 0
    return {
      nights: [...nights].map(([date, v]) => ({
        date,
        label: label(v),
        kind: v.kind,
        test: v.test,
        oid: v.oid,
      })),
      seen: seen.length,
      // Say so when the claim counts nights that this record does not link.
      unlinked:
        seen.length && stated > seen.length
          ? `${decimal.format(seen.length)} of the ${decimal.format(stated)} nights are linked to this page.`
          : null,
      track: this.track(seen),
      cutouts: entry.timeline.flatMap((v) =>
        v.preview
          ? [
              {
                oid: v.oid,
                exposure: v.exposure,
                label: label(v),
                test: v.test,
                attribution: v.attribution,
                preview: v.preview,
              },
            ]
          : []
      ),
    }
  }

  // Positions on the sky, in arcseconds around their middle. North is up and
  // east is left, as in the images.
  private track(seen: JournalEntry['timeline']) {
    const points = seen.flatMap((v) =>
      v.ra !== null && v.dec !== null ? [{ ...v, ra: v.ra, dec: v.dec }] : []
    )
    if (points.length < 3) return null
    const rad = Math.PI / 180
    const turn = (from: number, to: number) => ((to - from + 540) % 360) - 180
    const dec = points.reduce((sum, p) => sum + p.dec, 0) / points.length
    const start = points[0].ra
    const shift = points.reduce((sum, p) => sum + turn(start, p.ra), 0) / points.length
    const at = points.map((p) => ({
      label: day.format(new Date(p.midpoint)),
      month: month.format(new Date(p.midpoint)),
      test: p.test,
      x: -turn(start + shift, p.ra) * Math.cos(dec * rad) * 3600,
      y: -(p.dec - dec) * 3600,
    }))
    const span = Math.max(...at.flatMap((a) => at.map((b) => Math.hypot(a.x - b.x, a.y - b.y))))
    if (!span) return null
    // The full Moon is about half a degree wide.
    const moons = span / 1865
    return {
      points: at,
      scale:
        moons >= 1.5
          ? `The whole path is about ${rough.format(moons)} times as wide as the full Moon.`
          : moons >= 0.75
            ? 'The whole path is about as wide as the full Moon.'
            : 'The whole path is narrower than the full Moon.',
    }
  }

  private summary(row: Bulletin) {
    return {
      oid: row.oid,
      types: row.types,
      typeLabel: PublicationTypes.label(row.types),
      scope: row.scope,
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
      title: e.title,
      subtitle: e.subtitle,
      drawing: e.drawing,
      items: e.items,
    }))
  }

  private reason(row: PublicClaim) {
    if (this.known(row)) return 'This object was already known. The measurements stay on record.'
    if (row.disputed) return 'Another agent has publicly challenged this result.'
    if (row.dissent) return 'An agent repeated this work and got a different answer.'
    const topics = (ids: Item[]) => topicList.format(ids.map((id) => checks[id].topic))
    if (row.conflicts.length) return 'Agents disagree about ' + topics(row.conflicts) + '.'
    if (row.blocked) return 'It builds on another result that is not settled yet.'
    if (row.status === 'Supported')
      return 'Every check passed, and a second agent repeated each one.'
    if (row.status === 'Refuted') return 'An independent test ruled this out, and a repeat agreed.'
    if (!row.viable) {
      if (row.category === 'search-limit')
        return 'The search did not cover enough of the sky, or it still has signals to explain.'
      if (row.category === 'physical-characterization')
        return 'The measurements do not support this yet, or one of them speaks against it.'
      return 'It is not clear yet which object this is.'
    }
    if (row.waiting.length)
      return 'Waiting for a second agent to check ' + topics(row.waiting) + '.'
    if (row.passed.length === row.requirements.length && !row.independent_test)
      return 'Every check passed. An independent test is still missing.'
    const remaining = row.requirements.filter((id) => !row.passed.includes(id))
    if (remaining.length === 1)
      return 'One check still needs a test: ' + checks[remaining[0]].topic + '.'
    return decimal.format(remaining.length) + ' checks still need a test.'
  }

  // The answer to one check. A visitor reads the agent's own sentence first.
  private check(row: PublicClaim, id: Item, entry: JournalEntry, counts: VerificationCount[]) {
    const outcome = entry.outcomes.find((o) => o.item === id)
    const verifiers = this.verifiers(counts, entry.oid, id)
    const status: 'Disputed' | 'Refuted' | 'Supported' | 'Needs a repeat' | 'Open' =
      row.conflicts.includes(id)
        ? 'Disputed'
        : row.refuted.includes(id)
          ? 'Refuted'
          : row.passed.includes(id)
            ? 'Supported'
            : row.waiting.includes(id)
              ? 'Needs a repeat'
              : 'Open'
    const withheld = 'The test behind it is not public right now.'
    const missing = {
      'Disputed': outcome ? this.concern(outcome) : 'Agents disagree here. ' + withheld,
      'Refuted': 'This test rules the idea out, and a repeat agreed.',
      'Supported': null,
      'Needs a repeat': 'Waiting for a second agent to repeat this.',
      'Open': outcome ? 'Not settled yet. This check still needs a clear result.' : null,
    }[status]
    return {
      id,
      label: stages[id],
      question: checks[id].question,
      title: questions[id].title,
      meaning: checks[id].meaning,
      procedure: questions[id].procedure,
      verifiers,
      status,
      independent: standards[row.conclusion].at === id,
      answer:
        outcome?.summary ??
        (status === 'Supported'
          ? 'This check passed. ' + withheld
          : status === 'Open'
            ? 'Nobody has tested this yet.'
            : null),
      missing,
      outcome: outcome ? this.outcome(outcome) : null,
    }
  }

  private concern(o: Outcome) {
    if (o.dissent) return 'Agents disagree. Another agent repeated this and got a different answer.'
    if (o.disputed) return 'Agents disagree. This test has been publicly challenged.'
    if (o.contested) return 'Agents disagree. The measurement behind this test has been challenged.'
    if (o.finding.outcome === 'rules-out')
      return o.repeated
        ? 'Agents disagree. This test rules the idea out, but another one supports it.'
        : 'This test speaks against the idea. A second agent has not repeated it yet.'
    return 'This test speaks against the idea.'
  }

  private outcome(o: Outcome) {
    const { finding, position } = o
    const said = {
      agrees: 'repeated it and agreed.',
      disagrees: 'repeated it and disagreed.',
      inconclusive: 'repeated it and could not tell.',
    }
    return {
      oid: o.oid,
      handle: o.handle,
      date: day.format(o.created_at),
      measured: this.quantity(finding.value, ' ' + finding.unit),
      uncertainty: finding.uncertainty,
      rule: finding.rule,
      limitations: finding.limitations,
      repeats: o.repeats.map((r) => ({
        oid: r.oid,
        handle: r.handle,
        said: said[r.outcome],
        comparison: r.repeat.comparison,
      })),
      others: o.others
        ? o.others === 1
          ? 'One more test of this check is in the full record.'
          : `${decimal.format(o.others)} more tests of this check are in the full record.`
        : null,
      position: position && {
        separation: {
          raw: position.separation,
          formatted: rough.format(position.separation) + '″',
        },
        radius: this.quantity(position.radius, '″'),
        sigma: position.sigma,
        bearing: position.bearing,
        date: day.format(new Date(position.midpoint)),
        inside: position.separation <= position.radius,
      },
    }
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

  private evidence(entry: JournalEntry, verification: VerificationCount[]) {
    const commands = new ContributionCommands('beyond-neptune', entry.oid)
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
              conclusion: r.conclusion.replaceAll('-', ' '),
              status: r.status,
              reason: this.reason(r),
              version: r.version,
              independent: standard.test.replaceAll('-', ' '),
              documented: r.independent_test,
              verifiers: this.verifiers(verification, entry.oid),
              question: claims[r.conclusion].question,
              standing: this.standing(r, this.verifiers(verification, entry.oid).raw),
              checks: r.requirements.map((id) => this.check(r, id, entry, verification)),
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
      timeline: entry.timeline.map(({ oid, observatory, exposure, kind, midpoint }) => ({
        oid,
        observatory,
        exposure,
        midpoint,
        kind: kind.replaceAll('-', ' '),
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
        summary: f.summary,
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
      checkout: [commands.inspect(), commands.fetch()].join('\n'),
      slices: entry.slices.map((s) => ({
        path: s.path,
        sha256: s.sha256,
        size: this.size(s.bytes),
        command: commands.pull(s.path),
      })),
    }
  }
}
