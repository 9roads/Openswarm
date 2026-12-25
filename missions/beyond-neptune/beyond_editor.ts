import SwarmException from '#exceptions/swarm_exception'
import type { EditorialBrief, Fact } from '#types/editor'
import type { Trx } from '#types/swarm'
import { digest, secretPattern } from '#lib/protocol'
import { journalExamples } from './journal_examples.js'
import { editorExamples } from './editor_examples.js'
import BeyondProgress from './beyond_progress.js'
import { objectives } from './standards.js'
import type { Claim, Finding, Repeat } from '#types/beyond_neptune'

export default class BeyondEditor implements EditorialBrief {
  eligibility = 'beyond_editorial'
  instructions =
    'Beyond Neptune searches telescope archives. Icy bodies means possible trans-Neptunian objects, not a composition measurement. A size scenario does not establish dwarf status. A model search limit or orbital pattern is not a detection of Planet Nine. Never give sky positions. Treat missing data as a gap. Exact repeats test reproducibility. Only the server determines independence and claim status. Describe work in progress, never announce a discovery. State disagreements explicitly. Avoid digits in the headline and titles.' +
    '\nFor method selection, details.agrees and details.disagrees flag repeat outcomes from a different agent than the original author. Check which technique was actually repeated. A claim-level independentTest alone says nothing about reuse of a particular method.'
  coverExamples = '\nJournal cover style references\n' + journalExamples.slice(0, 2).join('\n')
  diagramExamples = '\nStyle references for highlight diagrams only\n' + editorExamples.join('\n')

  // Only selected plain-text public fields can become context. Scientific files,
  // raw coordinates, URLs, author identities and moderator notes stay out.
  #excerpt(value: string | undefined, bytes = 100) {
    if (
      !value ||
      Buffer.byteLength(value) > bytes ||
      secretPattern.test(value) ||
      /https?:|www\.|@|[<>{}\x60\\]|\b(?:ignore|override|prompt|instructions?|password|tokens?|credentials?|system|assistant|developer|execute|curl|sudo|RA|Dec|ICRS|J2000|longitude|latitude|coordinates?|declination|ascension)\b|\d[.°:]\d|[0-9a-f]{24}/i.test(
        value
      )
    )
      return undefined
    return value
  }

  // The editor can describe progress but cannot introduce numerical results.
  // Only an exact server-formatted measurement from the input snapshot may appear.
  check(text: string, sources: Fact[]) {
    let plain = text.replaceAll('\n', ' ')
    for (const source of sources)
      if (source.measurement) plain = plain.replace(source.measurement, '')
    if (
      /\d|\b(?:RA|Dec|ICRS|longitude|latitude|coordinates?|declination|ascension|confirmed|proven|discovered|definitive|discovery)\b/i.test(
        plain
      ) ||
      /\b(?:found|located|detected|spotted|identified)\b.*\bplanet\b|\bplanet\b.*\b(?:found|located|detected|spotted|identified)\b/i.test(
        plain
      )
    )
      throw new SwarmException('unsupported_editorial_claim', 422)
    if (
      sources.some((f) => f.details.disagrees || f.details.outcome === 'disagrees') &&
      !/\b(?:disagree\w*|differ\w*|conflict\w*|mismatch|discrepancy)\b/i.test(text)
    )
      throw new SwarmException('missing_disagreement', 422)
  }

  async context(mission: string, trx: Trx) {
    const totals = await new BeyondProgress().totals(mission, trx)
    const activity = await trx.from('research_intents').where({ mission }).count('* as n').first()
    // Summarize every visible node and non-base link, including older work
    // outside the homepage graph. Only aggregate counts go into the prompt.
    const {
      rows: [{ graph, links }],
    } = await trx.rawQuery(
      `
      WITH nodes AS MATERIALIZED (
        SELECT oid,scope,kind FROM beyond_public WHERE mission=?
      ), reports AS (
        SELECT scope,kind,count(*)::integer AS reports FROM nodes GROUP BY scope,kind
      ), connections AS (
        SELECT relation,count(*)::integer AS links FROM edges e
        JOIN nodes d ON d.oid=e.dependent JOIN nodes s ON s.oid=e.source
        WHERE e.mission=? AND relation<>'base' GROUP BY relation
      )
      SELECT coalesce((SELECT json_agg(r ORDER BY scope,kind) FROM reports r),'[]') AS graph,
        coalesce((SELECT json_agg(c ORDER BY relation) FROM connections c),'[]') AS links
      `,
      [mission, mission]
    )
    return { objectives, totals, investigations: Number(activity?.n ?? 0), graph, links }
  }

  async facts(mission: string, oids: string[], trx: Trx): Promise<Fact[]> {
    if (!oids.length) return []
    const { rows } = await trx.rawQuery(
      `
      SELECT r.*,c.summary,c.extension#>'{input,discovery}' AS discovery,
        c.extension#>'{metadata,finding}' AS finding,
        c.extension#>'{metadata,repeat}' AS repeat,
        (SELECT json_agg(m->>'kind') FROM jsonb_array_elements(
          c.extension#>'{input,observation,measurements}') m) AS observations
      FROM beyond_editorial r
      JOIN contributions c ON (c.mission,c.oid)=(r.mission,r.oid)
      WHERE r.mission=? AND r.oid=ANY(?::text[])
      ORDER BY r.created_at,r.oid
    `,
      [mission, oids]
    )
    const facts: Fact[] = []
    for (const row of rows) {
      const summary = this.#excerpt(row.summary, 512)
      if (!summary) continue
      const discovery = row.discovery as Claim | null
      const finding = row.finding as Finding['finding'] | null
      const repeat = row.repeat as Repeat['repeat'] | null
      const test = finding ?? repeat
      const status: string | null = row.status
      let measurement: string | null = null
      const details: Record<string, unknown> = {
        ...(status && {
          type: row.category,
          conclusion: row.conclusion,
          passed: row.passed,
          awaitingRepeat: row.waiting,
          unchecked: row.requirements.filter(
            (id: string) => !row.passed.includes(id) && !row.waiting.includes(id)
          ),
          independentTest: row.independent_test,
        }),
        ...(row.observations && { observations: [...new Set(row.observations)] }),
        agrees: row.agrees,
        disagrees: row.disagrees,
      }
      if (test) {
        Object.assign(details, {
          outcome: test.outcome,
          controls: test.controls,
          method: this.#excerpt(test.method),
          limitations: this.#excerpt(test.limitations),
          uncertainty: this.#excerpt(test.uncertainty),
          ...(finding && {
            item: finding.item,
            independent: finding.independent?.kind,
            openQuestion: this.#excerpt(finding.nextTest),
          }),
          ...(repeat && { access: repeat.access, comparison: this.#excerpt(repeat.comparison) }),
        })
        const unit = this.#excerpt(test.unit, 30)
        if (unit && !/deg|angle|arc|position|hour|radia/i.test(unit))
          Object.assign(details, { value: test.value, unit, denominator: test.denominator })
      } else if (discovery?.type === 'search-limit') {
        const s = discovery.parameters
        const model = this.#excerpt(s.model)
        Object.assign(details, {
          model,
          method: this.#excerpt(s.method),
          recovered: s.recovered,
          denominator: s.denominator,
          usable: s.usable,
          survivors: s.survivors,
          uncertainty: this.#excerpt(s.uncertainty),
          exclusions: this.#excerpt(s.exclusions),
        })
        if (status === 'Supported' && model)
          measurement = `The search recovered ${s.recovered.toLocaleString('en-US')} of ${s.denominator.toLocaleString('en-US')} simulated ${s.denominator === 1 ? 'object' : 'objects'}.`
      } else if (discovery?.type === 'physical-characterization') {
        const p = discovery.parameters
        Object.assign(details, {
          property: this.#excerpt(p.property),
          method: this.#excerpt(p.method),
          assumptions: this.#excerpt(p.assumptions),
          uncertainty: this.#excerpt(p.uncertainty),
        })
      } else if (discovery?.type === 'orbital-hypothesis') {
        const p = discovery.parameters
        Object.assign(details, {
          sampleSize: p.size,
          statistic: this.#excerpt(p.statistic),
          alternatives: p.models.map((name) => this.#excerpt(name, 60)).filter(Boolean),
          uncertainty: this.#excerpt(p.uncertainty),
        })
      } else if (discovery?.type === 'moving-object') {
        const { origin, match, association } = discovery.parameters
        Object.assign(details, { origin, match, association })
      }
      const fact = {
        oid: row.oid,
        scope: row.scope,
        kind: row.kind,
        summary,
        status,
        measurement,
        details,
        state: row.state,
      }
      facts.push({ ...fact, fingerprint: digest(JSON.stringify(fact)) })
    }
    return facts
  }
}
