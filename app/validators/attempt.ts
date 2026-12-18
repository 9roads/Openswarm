import vine from '@vinejs/vine'
import { activities } from '#lib/protocol'
import { requestKey, objectId, generation, publicText } from '#validators/publication'

export const attemptValidator = vine.create({
  activity: vine.enum(activities).optional(),
  decision: vine
    .object({
      probability: vine.number({ strict: true }).range([0, 1]).nullable(),
      sample: vine.number({ strict: true }).withoutDecimals().range([0, 2147483647]),
      draw: vine.number({ strict: true }).range([0, 1]).nullable(),
      reason: publicText.clone().minLength(1).maxLength(240).optional(),
    })
    .optional(),
  key: requestKey.clone(),
  intent: publicText.clone().minLength(1).maxLength(240),
  base: objectId.clone(),
  scope: vine.string().minLength(1).maxLength(48).optional(),
})
export const leaseValidator = vine.create({ generation: generation.clone() })
export const progressValidator = vine.create({
  generation: generation.clone(),
  progress: publicText.clone().minLength(1).maxLength(240),
})
export const releaseValidator = vine.create({
  generation: generation.clone(),
  reason: publicText.clone().minLength(1).maxLength(240).optional(),
})
export const reviewsValidator = vine.create({
  sources: vine.array(objectId.clone()).minLength(1).maxLength(17).distinct(),
})
