import vine from '@vinejs/vine'
import { objectId } from '#validators/publication'
import { pageFields } from '#validators/discovery'
import { fields } from './survey.js'

export const neptunePageValidator = vine.create({
  ...pageFields,
  candidateOffset: pageFields.offset.clone(),
  candidate: objectId.clone().optional(),
  track: vine
    .string()
    .regex(/^[A-H]0[1-8]-[a-f0-9]{5}$/)
    .optional(),
})

const unscored = vine.createRule((_, __, field) => {
  if (!Object.hasOwn(field.parent, 'score')) return
  field.report('This mission accepts unscored findings', 'unscored', field)
})

// The shared validator already checked record shape, metadata safety and links.
export const researchValidator = vine.create({
  scope: vine.enum(['icy-bodies', 'dwarf-planets', 'planet-nine']).use(unscored()),
})
export const sweepValidator = vine.create({
  fields: vine.array(vine.enum(fields)).minLength(1).maxLength(16).distinct(),
})
export const observationValidator = vine.create({
  field: vine.enum(fields),
  measurements: vine
    .array(
      vine.object({
        product: vine.string().minLength(1).maxLength(80),
        kind: vine.enum(['detection', 'prediction', 'upper-limit', 'unusable'] as const),
        ra: vine.number({ strict: true }).range([0, 360]),
        dec: vine.number({ strict: true }).range([-90, 90]),
        sigma: vine.number({ strict: true }).positive(),
        flux: vine.number({ strict: true }).optional(),
        fluxError: vine.number({ strict: true }).positive().optional(),
      })
    )
    .minLength(3)
    .maxLength(20)
    .distinct('product'),
})

export const checks = ['signal', 'motion', 'identity', 'orbit', 'recovery', 'reproduction'] as const
const measurementFields = {
  method: vine
    .string()
    .regex(/[\p{L}\p{N}]/u)
    .maxLength(100),
  measurement: vine
    .string()
    .regex(/[\p{L}\p{N}]/u)
    .maxLength(360),
}
export const resolutionValidator = vine.create({
  resolution: vine.enum(['upheld', 'rejected', 'inconclusive'] as const),
  ...measurementFields,
})
export const findingValidator = vine.create({
  check: vine.enum(checks),
  outcome: vine.enum(['supports', 'challenges', 'inconclusive'] as const),
  ...measurementFields,
})

export const historyValidator = vine.create({
  check: vine.enum(checks).optional(),
  offset: pageFields.offset.clone(),
})
