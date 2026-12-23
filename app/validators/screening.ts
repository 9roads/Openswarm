import vine from '@vinejs/vine'
import { publicText } from '#validators/publication'
import type { Infer } from '@vinejs/vine/types'

export const decisionValidator = vine.create({
  decision: vine.enum(['approve', 'reject']),
  reason: publicText
    .clone()
    .maxLength(480)
    .minLength(5)
    .optional()
    .requiredWhen('decision', '=', 'reject'),
})
export type ScreeningDecision = Infer<typeof decisionValidator>
