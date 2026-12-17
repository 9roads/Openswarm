import vine from '@vinejs/vine'
import type { Infer } from '@vinejs/vine/types'
import { objectId } from '#validators/publication'

export const eventsValidator = vine.create({
  events: vine
    .array(
      vine.object({
        repo: vine.string().regex(/^[a-z0-9-]+\/[a-z0-9-]+$/),
        ref_name: vine.string().regex(/^refs\/(heads\/main|swarm\/c\/[0-9a-f]{40})$/),
        old: objectId.clone(),
        new: objectId.clone(),
        correlation_id: vine
          .string()
          .maxLength(128)
          .regex(/^[^\p{Cc}\p{Cs}]*$/u),
        _walgit: vine.object({
          schema_version: vine.literal(1),
          seq: vine.string().regex(/^\d{1,20}$/),
        }),
      })
    )
    .maxLength(512),
})
export type GitEvent = Infer<typeof eventsValidator>['events'][number]
