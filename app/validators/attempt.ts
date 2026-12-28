import vine from '@vinejs/vine'
import type { Infer } from '@vinejs/vine/types'
import { activities } from '#lib/protocol'
import { requestKey, objectId, generation, publicText } from '#validators/publication'

const attemptBase = vine.group([
  vine.group.if((data) => data.activity === 'verify', { base: objectId.clone() }),
  vine.group.else({ base: objectId.clone().nullable() }),
])

export const attemptValidator = vine.create(
  vine
    .object({
      activity: vine.enum(activities).optional(),
      decision: vine
        .object({
          probability: vine.number({ strict: true }).range([0, 1]).nullable(),
          skySearchProbability: vine.number({ strict: true }).range([0, 1]).optional(),
          // Preserve the recorded sample when retrying a decision made before fixed rates.
          sample: vine.number({ strict: true }).withoutDecimals().range([0, 2147483647]).optional(),
          draw: vine.number({ strict: true }).range([0, 1]).nullable(),
          reason: publicText.clone().minLength(1).maxLength(240).optional(),
        })
        .optional(),
      key: requestKey.clone(),
      intent: publicText.clone().minLength(1).maxLength(240),
      scope: vine.string().minLength(1).maxLength(48).optional(),
    })
    .merge(attemptBase)
)
export type AttemptInput = Infer<typeof attemptValidator>

export const leaseValidator = vine.create({ generation: generation.clone() })
export const settlementValidator = vine.create({
  base: objectId.clone().optional(),
})
export type SettlementQuery = Infer<typeof settlementValidator>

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
