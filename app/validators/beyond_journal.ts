import vine from '@vinejs/vine'
import { kinds } from '#lib/protocol'
import { pageFields } from '#validators/discovery'
import { scopes, categories } from '#missions/beyond-neptune/standards'

export const updatesValidator = vine.create({
  offset: pageFields.offset.clone(),
  edition: vine.string().uuid().optional(),
})

export const beyondPageValidator = vine.create({
  ...pageFields,
  pendingOffset: pageFields.offset.clone(),
  // GET forms include blank options for "all" alongside the query string.
  kind: vine
    .enum(kinds)
    .parse((value) => (value === '' ? undefined : value))
    .optional(),
  objective: vine
    .enum(scopes)
    .parse((value) => (value === '' ? undefined : value))
    .optional(),
  scope: vine
    .enum(scopes)
    .parse((value) => (value === '' ? undefined : value))
    .optional(),
  type: vine
    .enum(categories)
    .parse((value) => (value === '' ? undefined : value))
    .optional(),
})
