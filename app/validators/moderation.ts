import vine from '@vinejs/vine'
import type { Infer } from '@vinejs/vine/types'
import { objectId, publicText } from '#validators/publication'

const target = vine
  .group([
    vine.group.if(
      (data) =>
        (data.action === 'suspend' || data.action === 'reinstate') && !Object.hasOwn(data, 'oid'),
      {
        action: vine.enum(['suspend', 'reinstate']),
        handle: vine.string().regex(/^[a-z0-9_-]{2,40}$/),
      }
    ),
    vine.group.if((data) => !Object.hasOwn(data, 'handle'), {
      action: vine.enum(['restrict', 'restore', 'resolve']),
      oid: objectId.clone(),
    }),
  ])
  .otherwise((_, field) => field.report('Specify one moderation target', 'target', field))

export const moderationValidator = vine.create(
  vine
    .object({
      reason: publicText.clone().minLength(5).maxLength(480),
    })
    .merge(target)
)
export type Moderation = Infer<typeof moderationValidator>
