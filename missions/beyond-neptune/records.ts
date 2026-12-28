import ObservationTime from './observation_time.js'
import vine from '@vinejs/vine'
import { objectId, publicText } from '#validators/publication'
import { moving, physical, limits, orbital, questions } from './standards.js'

const id = vine.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/)
const body = vine.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/)
const text = publicText.clone().minLength(1).maxLength(240)
const scalar = vine.number({ strict: true })
const angle = scalar.clone().range([0, 360])
const count = vine.number({ strict: true }).withoutDecimals().range([0, Number.MAX_SAFE_INTEGER])
const total = vine.number({ strict: true }).withoutDecimals().range([1, Number.MAX_SAFE_INTEGER])
const hash = vine.string().regex(/^[a-f0-9]{64}$/)
const fraction = vine.number({ strict: true }).range([0, 1])
const flag = vine.boolean({ strict: true })

const completeSample = vine.createRule((value, _, field) => {
  if (!Array.isArray(value) || value.length === field.parent.size) return
  field.report('Supply one direction per sample member', 'completeSample', field)
})

const midpoint = vine.createRule((value, _, field) => {
  if (typeof value !== 'string' || ObservationTime.valid(value)) return
  field.report('Use a valid UTC midpoint', 'midpoint', field)
})
const utc = vine.string().use(midpoint())
// Keep calendar dates in their submitted form. Converting local midnight to
// UTC can otherwise shift a survey boundary to the previous observing day.
const date = vine
  .date({ formats: ['YYYY-MM-DD'] })
  .transform((_day, field) => String(field.parent[field.name]))
const ids = vine.array(id.clone()).minLength(1).maxLength(8).distinct()

export const inputsValidator = vine.create({
  inputs: vine
    .array(
      vine
        .object({
          id: id.clone(),
          source: text.clone(),
          release: text.clone(),
          product: text.clone(),
          exposure: id.clone().optional(),
          constituents: vine.array(id.clone()).minLength(1).maxLength(64).distinct().optional(),
          reduction: id.clone().optional(),
          detector: id.clone().optional(),
          selection: text.clone(),
          planes: ids.clone(),
          transform: text.clone(),
          tool: text.clone(),
          providerChecksum: text.clone().optional(),
          attribution: text.clone(),
          terms: text.clone(),
        })
        .merge(
          vine.group([
            vine.group.if((row) => row.share !== undefined, {
              share: vine.object({
                path: vine
                  .string()
                  .maxLength(240)
                  .regex(/^data\/[A-Za-z0-9._/-]+$/),
                permission: text.clone(),
              }),
            }),
            vine.group.else({ bytes: total.clone(), sha256: hash.clone() }),
          ])
        )
    )
    .minLength(1)
    .maxLength(8)
    .distinct('id'),
})

const position = {
  ra: scalar.clone().range([0, 360]),
  dec: scalar.clone().range([-90, 90]),
  frame: vine.enum(['ICRS', 'J2000'] as const),
  sigmaArcsec: scalar.clone().positive(),
}
// Fixed size raw grayscale pixels. No remote URLs or image decoders on the server.
const preview = vine.object({
  pixels: vine
    .string()
    .fixedLength(3072)
    .regex(/^[a-zA-Z0-9+/]+$/),
  x: scalar.clone().range([0, 47]),
  y: scalar.clone().range([0, 47]),
  arcsecPerPixel: scalar.clone().positive(),
})
export const observationValidator = vine.create({
  target: text.clone(),
  measurements: vine
    .array(
      vine
        .object({
          inputs: ids.clone(),
          exposure: id.clone(),
          nativeTime: text.clone(),
          durationSeconds: scalar.clone().positive(),
          scale: vine.enum(['UTC', 'TAI', 'TT', 'TDB'] as const),
          utcMidpoint: utc.clone(),
          observatory: id.clone(),
          band: id.clone(),
          method: text.clone(),
        })
        .merge(
          vine.group([
            vine.group.if((d) => d.kind === 'detection', {
              kind: vine.literal('detection'),
              ...position,
              publishedSource: text.clone(),
              flux: scalar.clone().optional(),
              fluxError: scalar.clone().positive().optional(),
              fluxUnit: text.clone().optional(),
              preview: preview.clone().optional(),
            }),
            vine.group.if((d) => d.kind === 'prediction', {
              kind: vine.literal('prediction'),
              ...position,
              model: text.clone(),
              radiusArcsec: scalar.clone().positive().max(648000),
            }),
            vine.group.if((d) => d.kind === 'upper-limit', {
              kind: vine.literal('upper-limit'),
              coverage: fraction.clone().positive(),
              depth: scalar.clone(),
              unit: text.clone(),
              exclusions: text.clone(),
            }),
            vine.group.else({ kind: vine.literal('unusable'), reason: text.clone() }),
          ])
        )
    )
    .minLength(1)
    .maxLength(16),
})

const assessment = vine.object({
  outcome: vine.enum(['consistent', 'uncertain', 'excluded'] as const),
  evidence: text.clone(),
})
export const claimValidator = vine.create(
  vine
    .object({
      subject: text.clone(),
      claim: publicText.clone().minLength(8).maxLength(480),
      dependencies: vine.array(objectId.clone()).maxLength(8).distinct(),
      revisionOf: objectId.clone().optional(),
    })
    .merge(
      vine.group([
        vine.group.if((d) => d.type === 'moving-object', {
          type: vine.literal('moving-object'),
          conclusion: vine.enum(moving),
          parameters: vine.object({
            body: body.clone(),
            association: vine.enum(['distinct', 'unresolved', 'alias'] as const),
            sameAs: objectId.clone().optional(),
            match: vine.enum(['known', 'none', 'unresolved'] as const),
            catalogue: text.clone().optional(),
            checkedOn: date.clone().optional(),
            orbit: text.clone().optional(),
            nights: total.clone().optional(),
            elements: vine
              .object({
                epoch: date.clone(),
                axisAU: scalar.clone().positive().max(1e6),
                eccentricity: scalar.clone().range([0, 1 - Number.EPSILON]),
                inclination: scalar.clone().range([0, 180]),
                node: angle.clone(),
                argument: angle.clone(),
              })
              .optional(),
            transNeptunian: flag.clone().optional(),
            model: text.clone().optional(),
            alternatives: text.clone().optional(),
            nextPosition: text.clone().optional(),
            origin: vine.enum(['targeted', 'blind'] as const),
            falseAlarm: text.clone().optional(),
          }),
        }),
        vine.group.if((d) => d.type === 'physical-characterization', {
          type: vine.literal('physical-characterization'),
          conclusion: vine.enum(physical),
          parameters: vine.object({
            body: body.clone(),
            orbit: text.clone(),
            property: text.clone(),
            method: text.clone(),
            assumptions: text.clone(),
            value: scalar.clone(),
            unit: text.clone(),
            uncertainty: text.clone(),
            massEvidence: vine
              .enum(['mutual-orbit', 'perturbations', 'published-dynamics'] as const)
              .optional(),
            candidacy: text.clone().optional(),
            component: vine.enum(['primary', 'companion', 'unresolved'] as const).optional(),
            criteria: vine
              .object({
                solarOrbit: assessment.clone(),
                notSatellite: assessment.clone(),
                uncleared: assessment.clone(),
                equilibrium: assessment.clone(),
              })
              .optional(),
          }),
        }),
        vine.group.if((d) => d.type === 'search-limit', {
          type: vine.literal('search-limit'),
          conclusion: vine.enum(limits),
          parameters: vine.object({
            region: text.clone(),
            fieldCenters: vine
              .array(
                vine.object({
                  ra: angle.clone(),
                  dec: scalar.clone().range([-90, 90]),
                })
              )
              .minLength(1)
              .maxLength(128)
              .optional(),
            start: date.clone(),
            end: date.clone(),
            model: text.clone(),
            method: text.clone(),
            denominator: total.clone(),
            recovered: count.clone(),
            usable: count.clone(),
            survivors: count.clone(),
            uncertainty: text.clone(),
            exclusions: text.clone(),
            efficiency: fraction.clone(),
            weighting: text.clone().optional(),
          }),
        }),
        vine.group.else({
          type: vine.literal('orbital-hypothesis'),
          conclusion: vine.enum(orbital),
          parameters: vine.object({
            sample: text.clone(),
            perihelia: vine
              .array(angle.clone())
              .minLength(1)
              .maxLength(128)
              .use(completeSample())
              .optional(),
            size: total.clone(),
            models: vine.array(text.clone()).distinct().minLength(2).maxLength(5),
            statistic: text.clone(),
            result: scalar.clone(),
            unit: text.clone(),
            uncertainty: text.clone(),
            selection: text.clone().optional(),
            prediction: objectId.clone().optional(),
          }),
        }),
      ])
    )
)

const measured = {
  method: text.clone(),
  value: scalar.clone(),
  unit: text.clone(),
  uncertainty: text.clone(),
  denominator: total.clone(),
  controls: vine.enum(['passed', 'failed', 'untested'] as const),
  limitations: text.clone(),
}
export const findingValidator = vine.create({
  discovery: objectId.clone(),
  evidence: objectId.clone(),
  resolves: objectId.clone().optional(),
  finding: vine.object({
    item: vine.enum(Object.keys(questions) as (keyof typeof questions)[]),
    subject: text.clone(),
    proposition: text.clone(),
    rule: text.clone(),
    tolerance: scalar.clone().nonNegative(),
    nextTest: text.clone(),
    outcome: vine.enum(['supports', 'challenges', 'inconclusive', 'rules-out'] as const),
    ...measured,
    independent: vine
      .object({
        kind: vine.enum([
          'visit',
          'prediction',
          'analysis',
          'reduction',
          'held-out',
          'simulator',
        ] as const),
        inputs: ids.clone(),
        basis: text.clone(),
        shared: text.clone(),
      })
      .optional(),
  }),
})
export const repeatValidator = vine.create({
  repeat: vine.object({
    ...measured,
    access: vine.enum(['shared', 'refetched', 'unavailable'] as const),
    outcome: vine.enum(['agrees', 'disagrees', 'inconclusive'] as const),
    comparison: text.clone(),
  }),
})
