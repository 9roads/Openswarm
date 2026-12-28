import type { Claim, Finding, Observation, Repeat, InputRecipe } from './types/research.js'
import { moving, physical, limits, type orbital, questions } from './standards.js'

const assessment = {
  outcome: 'uncertain',
  evidence: 'Insufficient constraints in the sample.',
} as const

// Link each sample visit, claim and finding to the same fictional subject.
export default class EvidenceExamples {
  constructor(
    readonly subject: string,
    readonly evidence: string
  ) {}

  input = {
    id: 'image1',
    source: 'ExampleSurvey',
    release: 'r1',
    product: 'frame-42',
    exposure: '42',
    selection: 'Complete calibrated exposure',
    planes: ['science'],
    transform: 'none',
    tool: 'reader 1.0',
    attribution: 'ExampleSurvey team',
    terms: 'CC0',
    bytes: 4096,
    sha256: 'b'.repeat(64),
  } satisfies InputRecipe

  observation(kind: Observation['measurements'][number]['kind']): Observation {
    const visit = {
      inputs: [this.input.id],
      exposure: this.input.exposure,
      nativeTime: '2020-01-01T00:00:00Z',
      durationSeconds: 60,
      scale: 'UTC' as const,
      utcMidpoint: '2020-01-01T00:00:30Z',
      observatory: 'W84',
      band: 'r',
      method: 'Point source fit',
    }
    const position = { ra: 62.3, dec: -3.2, frame: 'ICRS' as const, sigmaArcsec: 0.3 }
    const variants = {
      'detection': { ...position, publishedSource: 'Row 18 of the source table' },
      'prediction': { ...position, model: 'Orbit fit A', radiusArcsec: 2 },
      'upper-limit': { coverage: 0.92, depth: 23.1, unit: 'mag', exclusions: 'Masked stars' },
      'unusable': { reason: 'Chip gap at the predicted position' },
    }
    return {
      target: this.subject,
      measurements: [{ ...visit, kind, ...variants[kind] } as Observation['measurements'][number]],
    }
  }

  claim(conclusion: Claim['conclusion']): Claim {
    const common = { subject: this.subject, dependencies: [this.evidence] }
    if (moving.some((c) => c === conclusion)) {
      return {
        ...common,
        type: 'moving-object',
        conclusion: conclusion as (typeof moving)[number],
        claim: 'The measured positions fit the proposed orbit within the reported errors.',
        parameters: {
          body: 'sample-a',
          association: 'unresolved',
          origin: 'targeted',
          match: 'unresolved',
          orbit: 'Fit A with uncertainties in research/orbit.csv',
          ...(conclusion === 'new-tno' && { transNeptunian: true }),
          ...(['distant-mover', 'planet-nine-candidate'].includes(conclusion) && {
            model: 'Distant orbit A',
            alternatives: 'Nearer orbit B',
            nextPosition: 'See the frozen ephemeris in research/orbit.csv',
          }),
        },
      }
    }
    if (physical.some((c) => c === conclusion)) {
      return {
        ...common,
        type: 'physical-characterization',
        conclusion: conclusion as (typeof physical)[number],
        claim: 'The fitted property is consistent with the comparison sample.',
        parameters: {
          body: 'sample-a',
          orbit: 'Fit A',
          property: conclusion,
          method: 'Fit with simulated controls',
          assumptions: 'Fixed viewing geometry',
          value: 1.2,
          unit: 'relative to control',
          uncertainty: '0.2 standard error',
          ...(conclusion === 'mass' && { massEvidence: 'mutual-orbit' as const }),
          ...(conclusion === 'dwarf-candidate' && {
            component: 'primary' as const,
            criteria: {
              solarOrbit: assessment,
              notSatellite: assessment,
              uncleared: assessment,
              equilibrium: assessment,
            },
          }),
        },
      }
    }
    if (limits.some((c) => c === conclusion)) {
      return {
        ...common,
        type: 'search-limit',
        conclusion: conclusion as (typeof limits)[number],
        claim: 'The search recovered 80 of 100 injected sources in the test region.',
        parameters: {
          region: 'Field A',
          start: '2020-01-01',
          end: '2020-02-01',
          model: 'Uniform planted sources',
          method: 'Blind recovery',
          denominator: 100,
          recovered: 80,
          usable: 90,
          survivors: 0,
          efficiency: 0.8,
          uncertainty: '0.04 standard error',
          exclusions: 'Ten masked sources',
        },
      }
    }
    return {
      ...common,
      type: 'orbital-hypothesis',
      conclusion: conclusion as (typeof orbital)[number],
      claim: 'The angular concentration is consistent with the simulated selection function.',
      parameters: {
        sample: 'Sample A after quality cuts',
        size: 12,
        models: ['uniform', 'clustered'],
        statistic: 'Mean resultant length',
        result: 0.3,
        unit: 'dimensionless',
        uncertainty: 'Bootstrap standard error 0.1',
        selection: 'Survey footprint and depth',
        ...(conclusion === 'prediction' && { prediction: this.evidence }),
      },
    }
  }

  finding(item: Finding['finding']['item']): Finding {
    return {
      discovery: this.evidence,
      evidence: this.evidence,
      finding: {
        item,
        subject: this.subject,
        proposition: questions[item].title,
        method: 'Compare the measurements with frozen controls.',
        rule: 'Require a residual below two standard deviations.',
        tolerance: 0.1,
        value: 1.2,
        unit: 'standard deviations',
        denominator: 5,
        uncertainty: '0.3 standard error',
        controls: 'untested',
        outcome: 'inconclusive',
        limitations: 'The control set is incomplete.',
        nextTest: 'Repeat with the missing controls.',
      },
    }
  }

  verification = {
    repeat: {
      method: 'Count unique objects in the shared table.',
      value: 100,
      unit: 'objects',
      denominator: 100,
      uncertainty: 'Exact count',
      controls: 'passed',
      access: 'shared',
      outcome: 'agrees',
      comparison: 'The distinct count matches the report.',
      limitations: 'Only the table was checked.',
    },
  } satisfies Repeat
}
