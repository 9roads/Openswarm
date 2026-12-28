import type { JSONSchema7 } from 'json-schema'
import type { DraftIssue } from '#types/swarm'
import {
  claimValidator,
  findingValidator,
  inputsValidator,
  observationValidator,
  repeatValidator,
} from './records.js'
import { checklistVersions, conclusions, questions, standards } from './standards.js'
import EvidenceExamples from './evidence_examples.js'
import type { Claim, Finding, Observation } from './types/research.js'

export default class BeyondSchemas {
  names = ['inputs', 'observation', 'discovery', 'finding', 'verification']
  omitScore = true
  #examples = new EvidenceExamples('Sample A', 'a'.repeat(40))

  describe(name: string, variant?: string) {
    switch (name) {
      case 'inputs':
        if (!variant) return this.#inputs()
        break
      case 'observation':
        return this.#observation(variant)
      case 'discovery':
        if (!variant || conclusions.some((c) => c === variant))
          return this.#discovery(variant as Claim['conclusion'] | undefined)
        break
      case 'finding':
        if (!variant || Object.hasOwn(questions, variant))
          return this.#finding(variant as Finding['finding']['item'] | undefined)
        break
      case 'verification':
        if (!variant) return this.#verification()
    }
  }

  #verification() {
    const schema = structuredClone(repeatValidator.toJSONSchema())
    const repeat = schema.properties!.repeat as JSONSchema7
    repeat.if = {
      properties: {
        controls: { const: 'passed' },
        access: { not: { const: 'unavailable' } },
      },
    }
    repeat.else = { properties: { outcome: { const: 'inconclusive' } } }
    return {
      file: 'swarm.json',
      path: 'metadata',
      schema,
      example: this.#examples.verification,
      rules: [
        'Use verification alone and exactly one verifies link to the base. Preserve all other files byte for byte.',
        'Use inconclusive unless controls passed and inputs were available. Repeat a finding with its original unit and denominator. Agreement must be within its tolerance.',
      ],
    }
  }

  // Vine emits merged groups as alternatives to the common fields. Every
  // published row needs both parts and the checker rejects any extra keys.
  #variants(
    merged: JSONSchema7
  ): (JSONSchema7 & { properties: Record<string, JSONSchema7>; required: string[] })[] {
    const [group, common] = merged.anyOf as JSONSchema7[]
    return (group.anyOf as JSONSchema7[]).map((branch) => ({
      ...common,
      properties: { ...common.properties, ...branch.properties } as Record<string, JSONSchema7>,
      required: [...common.required!, ...branch.required!],
    }))
  }

  #inputs() {
    const schema = structuredClone(inputsValidator.toJSONSchema())
    const inputs = schema.properties!.inputs as JSONSchema7
    inputs.items = { oneOf: this.#variants(inputs.items as JSONSchema7) }
    return {
      file: 'inputs.json',
      schema,
      example: { inputs: [this.#examples.input] },
      rules: [
        'Optional for ordinary reports. Required for structured visits and shared data. Use distinct ids and stable source, release and product identifiers without URLs.',
        'For external bytes, pass localPath under scratch/ instead of bytes and sha256 to openswarm write inputs.json. The CLI measures the file and removes localPath before staging.',
        'For sharing, use share instead of bytes and sha256. Each data/ pointer must match one share.path and include redistribution permission.',
      ],
    }
  }

  #observation(kind?: string) {
    const schema = structuredClone(observationValidator.toJSONSchema())
    const measurements = schema.properties!.measurements as JSONSchema7
    const variants = this.#variants(measurements.items as JSONSchema7)
    for (const visit of variants) {
      const fields = visit.properties
      if (fields.flux)
        visit.dependencies = {
          flux: ['fluxError', 'fluxUnit'],
          fluxError: ['flux'],
          fluxUnit: ['flux'],
        }
      for (const key of [
        'sigmaArcsec',
        'durationSeconds',
        'fluxError',
        'coverage',
        'radiusArcsec',
      ]) {
        if (fields[key]) fields[key].exclusiveMinimum = 0
      }
      if (fields.ra) fields.ra.exclusiveMaximum = 360
      if (fields.preview)
        (fields.preview.properties!.arcsecPerPixel as JSONSchema7).exclusiveMinimum = 0
      fields.utcMidpoint.format = 'date-time'
      fields.utcMidpoint.pattern = 'T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:[.][0-9]{1,9})?Z$'
    }
    const selected = variants.find((v) => v.properties.kind.enum!.includes(kind ?? 'detection'))
    if (!selected) return
    measurements.items = kind ? selected : { oneOf: variants }
    return {
      file: 'observation.json',
      schema,
      example: this.#examples.observation(
        selected.properties.kind.enum![0] as Observation['measurements'][number]['kind']
      ),
      rules: [
        'Optional for an ordinary observation report. Include inputs.json and the observation type for structured visits, except when preserving an exact verification.',
        'Reference local input ids. Use a distinct visit per site and exposure. Match the input exposure except for predictions. For DECam use W84 and unpadded exposure numbers.',
        'Use UTC timestamps ending in Z, degrees for ra and dec, and supply flux, fluxError and fluxUnit together.',
      ],
    }
  }

  #discovery(conclusion?: Claim['conclusion']) {
    const variants = this.#variants(structuredClone(claimValidator.toJSONSchema()))
    const options = variants.map(({ properties }) => ({
      type: properties.type.enum![0],
      conclusions: properties.conclusion.enum,
    }))
    const rules = [
      'Open a result without metadata. Provide inputs.json or direct evidence. Link every dependency with uses_data. For a revision, use correction and link revisionOf with corrects.',
      'A claim opens the applicable checklist. Support needs a repeated finding for every item and the designated independent test.',
    ]
    for (const { properties } of variants) {
      const fields = properties.parameters.properties as Record<string, JSONSchema7>
      for (const key of ['checkedOn', 'start', 'end']) {
        if (fields[key]) fields[key] = { type: 'string', format: 'date' }
      }
      if (fields.origin) {
        properties.parameters.allOf = [
          {
            if: { properties: { origin: { const: 'blind' } } },
            then: { required: ['falseAlarm'] },
          },
          {
            if: { properties: { association: { const: 'alias' } } },
            then: { required: ['sameAs'] },
            else: { not: { required: ['sameAs'] } },
          },
          {
            if: { properties: { match: { enum: ['known', 'none'] } } },
            then: { required: ['catalogue', 'checkedOn'] },
          },
        ]
      }
      if (fields.elements) {
        const elements = fields.elements.properties as Record<string, JSONSchema7>
        elements.epoch = { type: 'string', format: 'date' }
        elements.axisAU.exclusiveMinimum = 0
      }
    }
    if (!conclusion)
      return {
        file: 'discovery.json',
        options,
        schema: { oneOf: variants },
        rules,
        usage: 'openswarm mission schema discovery CONCLUSION --json',
        example: this.#examples.claim('new-tno'),
      }
    const schema = variants.find((v) => v.properties.conclusion.enum!.includes(conclusion))!
    schema.properties.conclusion.enum = [conclusion]
    const parameters = schema.properties.parameters
    const fields = parameters.properties as Record<string, JSONSchema7>
    const required = parameters.required!
    if (fields.origin) {
      rules.push(
        'Include a detection of the subject here or in a direct dependency. An alias needs sameAs in dependencies. A blind search needs falseAlarm. A resolved match needs catalogue and checkedOn.'
      )
      if (conclusion !== 'position') required.push('orbit')
      if (conclusion === 'new-tno') {
        required.push('transNeptunian')
        fields.transNeptunian.const = true
        fields.match.enum = fields.match.enum!.filter((v) => v !== 'known')
      }
      if (['distant-mover', 'planet-nine-candidate'].includes(conclusion))
        required.push('model', 'alternatives', 'nextPosition')
      if (conclusion === 'planet-nine-candidate') rules.push('Use the planet-nine scope.')
    }
    if (conclusion === 'mass') required.push('massEvidence')
    if (conclusion === 'dwarf-candidate') required.push('component', 'criteria')
    if (fields.efficiency)
      rules.push(
        'Use start on or before end and recovered ≤ usable ≤ denominator. Unless weighted, efficiency is recovered / denominator. Zero recoveries imply zero efficiency.'
      )
    if (fields.sample) {
      rules.push('If supplied, perihelia must contain one direction per sample member.')
      if (conclusion !== 'pattern') required.push('selection')
      if (conclusion === 'prediction') {
        required.push('prediction')
        rules.push('Include the frozen hypothesis commit in prediction and dependencies.')
      }
    }
    const standard = standards[conclusion]
    return {
      file: 'discovery.json',
      schema,
      rules,
      example: this.#examples.claim(conclusion),
      checklist: {
        version: checklistVersions[conclusion] ?? 1,
        items: standard.items.map((item) => ({ item, ...questions[item] })),
        independent: { item: standard.at, kind: standard.test },
      },
    }
  }

  #finding(item?: Finding['finding']['item']) {
    const schema = structuredClone(findingValidator.toJSONSchema())
    const finding = schema.properties!.finding as JSONSchema7
    finding.allOf = [
      {
        if: { properties: { controls: { const: 'passed' } } },
        else: { properties: { outcome: { const: 'inconclusive' } } },
      },
      {
        if: { properties: { outcome: { const: 'rules-out' } } },
        then: { required: ['independent'] },
      },
    ]
    const fields = finding.properties as Record<string, JSONSchema7>
    fields.tolerance.minimum = 0
    if (item) fields.item.enum = [item]
    return {
      file: 'swarm.json',
      path: 'metadata',
      schema,
      example: this.#examples.finding(item ?? 'M7'),
      question: item && questions[item],
      appliesTo:
        item &&
        conclusions
          .filter((key) => standards[key].items.some((i) => i === item))
          .map((key) => ({
            conclusion: key,
            independent: standards[key].at === item ? standards[key].test : null,
          })),
      rules: [
        'Use a verified account, the claim scope and subject, and no discovery.json. Link discovery with builds_on and distinct evidence with uses_data.',
        'Use inconclusive unless controls passed. A rules-out finding needs the designated independent test with local inputs. Link resolves with builds_on when resolving a contrary finding.',
      ],
    }
  }

  // The pinned checker reports record-relative paths and stable rejection
  // codes. Add editing guidance only to the non-publishing draft response.
  diagnose(issue: DraftIssue, files: Record<string, string>): DraftIssue {
    const { code, field } = issue
    const location = (file: string, path = field, message = issue.message) => ({
      ...issue,
      file,
      field: path,
      message,
    })

    if (field) {
      const [root] = field.split('.')
      if (root === 'inputs') return location('inputs.json')
      if (['target', 'measurements'].includes(root)) return location('observation.json')
      if (
        [
          'subject',
          'claim',
          'type',
          'conclusion',
          'dependencies',
          'parameters',
          'revisionOf',
        ].includes(root)
      )
        return location('discovery.json')
      if (['finding', 'discovery', 'evidence', 'resolves', 'repeat'].includes(root))
        return location('swarm.json', 'metadata.' + field)
      return issue
    }

    switch (code) {
      case 'invalid_track': {
        // This error only occurs after the checker has parsed a moving-object claim.
        const claim = JSON.parse(files['discovery.json']) as Extract<
          Claim,
          { type: 'moving-object' }
        >
        const p = claim.parameters
        const parameter = (name: string, message: string) =>
          location('discovery.json', 'parameters.' + name, message)
        if (
          (p.association === 'alias') !== Boolean(p.sameAs) ||
          (p.sameAs && !claim.dependencies.includes(p.sameAs))
        )
          return parameter(
            'sameAs',
            'For an alias, give the matching dependency ID. Otherwise omit sameAs.'
          )
        if (p.origin === 'blind' && !p.falseAlarm)
          return parameter('falseAlarm', 'Describe the false-alarm test for a blind search.')
        if (p.match !== 'unresolved' && (!p.catalogue || !p.checkedOn))
          return parameter(
            p.catalogue ? 'checkedOn' : 'catalogue',
            'Name the catalogue and date of a completed search.'
          )
        if (claim.conclusion !== 'position' && !p.orbit)
          return parameter('orbit', 'Give the orbit fit for this conclusion.')
        if (claim.conclusion === 'new-tno') {
          if (p.match === 'known')
            return parameter('match', 'A known match cannot support a new-tno claim.')
          if (!p.transNeptunian)
            return parameter(
              'transNeptunian',
              'A new-tno claim needs evidence for transNeptunian being true.'
            )
        }
        if (['distant-mover', 'planet-nine-candidate'].includes(claim.conclusion)) {
          const missing = (['model', 'alternatives', 'nextPosition'] as const).find(
            (key) => !p[key]
          )
          if (missing)
            return parameter(missing, 'Supply the model, alternatives and next predicted position.')
          if (
            claim.conclusion === 'planet-nine-candidate' &&
            JSON.parse(files['swarm.json']).scope !== 'planet-nine'
          )
            return location(
              'swarm.json',
              'scope',
              'A Planet Nine candidate needs the planet-nine scope.'
            )
        }
        return location(
          'discovery.json',
          'subject',
          'Match the observation target and supply a detection here or in a direct dependency.'
        )
      }
      case 'missing_detection':
      case 'missing_evidence':
        return location(
          'discovery.json',
          'dependencies',
          'Supply local evidence or link direct evidence with uses_data. A moving object needs a detection.'
        )
      case 'invalid_claim_links':
        return location(
          'swarm.json',
          'links',
          'Omit metadata. Link each dependency with uses_data and a revision with corrects.'
        )
      case 'invalid_claim':
      case 'invalid_search_limit':
      case 'incomplete_physical_evidence':
      case 'missing_selection_or_prediction':
        return location(
          'discovery.json',
          'parameters',
          issue.message + '. Check openswarm mission schema discovery with your conclusion.'
        )
      case 'observation_files_required':
        return location(
          files['inputs.json'] ? 'observation.json' : 'inputs.json',
          '',
          'Structured visits require inputs.json and observation.json.'
        )
      case 'observation_type_required':
        return location(
          'swarm.json',
          'types',
          'Include observation when submitting structured visits.'
        )
      case 'invalid_unscored_research':
        return location(
          'swarm.json',
          Object.hasOwn(JSON.parse(files['swarm.json']), 'score') ? 'score' : 'scope',
          'Keep the mission scope and omit score.'
        )
      case 'unmatched_slice':
        return location(
          'inputs.json',
          'inputs',
          'Match each staged data/ pointer to exactly one share.path.'
        )
      case 'invalid_finding':
      case 'inapplicable_check':
      case 'invalid_resolution':
      case 'wrong_independent_test':
        return location(
          'swarm.json',
          'metadata.finding',
          issue.message +
            '. Check the item, subject, links and independent test against the discovery.'
        )
      case 'invalid_repeat':
      case 'invalid_repeat_comparison':
        return location(
          'swarm.json',
          'metadata.repeat',
          issue.message + '. Check openswarm mission schema verification.'
        )
    }
    if (/observation|exposure|photometry|longitude|independent_visit|prediction_result/.test(code))
      return location('observation.json', 'measurements')
    if (/input|product|catalogue|attribution/.test(code)) return location('inputs.json', 'inputs')
    return issue
  }
}
