import vine from '@vinejs/vine'
import { publicText } from '#validators/publication'
import type { Infer } from '@vinejs/vine/types'

export const screeningGrantValidator = vine.create({
  action: vine.enum(['grant', 'status', 'revoke']),
  mission: vine.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/),
  owner: vine.string().uuid(),
  hours: vine.number({ strict: true }).withoutDecimals().range([1, 24]).optional(),
})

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
