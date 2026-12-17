import vine from '@vinejs/vine'
import type { Infer } from '@vinejs/vine/types'
import { requestKey, objectId, generation, publicText } from '#validators/publication'

const slotCount = vine.createRule((value, _, field) => {
  if (field.parent.rule === 'replicate' || value === 1) return
  field.report('Only replication tasks may have multiple slots', 'slots', field)
})
export const claimValidator = vine.create({
  key: requestKey.clone(),
  intent: publicText.clone().minLength(1).maxLength(240),
})
export const attemptValidator = vine.create({
  key: requestKey.clone(),
  intent: publicText.clone().minLength(1).maxLength(240),
  base: objectId.clone(),
})
export const leaseValidator = vine.create({ generation: generation.clone() })
export const taskValidator = vine.create({
  goal: publicText.clone().minLength(1).maxLength(240),
  origin: objectId.clone(),
  scope: vine.string().minLength(1).maxLength(48),
  inputs: vine.array(objectId.clone()).distinct().maxLength(8),
  output: publicText.clone().minLength(1).maxLength(240),
  rule: vine.enum(['pass', 'evidence', 'replicate']),
  slots: vine.number({ strict: true }).withoutDecimals().range([1, 4]).use(slotCount()).optional(),
})
export type TaskRequest = Infer<typeof taskValidator>
