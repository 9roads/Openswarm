import vine from '@vinejs/vine'
import { researchTypes } from '#lib/protocol'
import { pageFields } from '#validators/discovery'
import { scopes, categories } from './standards.js'

export const updatesValidator = vine.create({
  offset: pageFields.offset.clone(),
  edition: vine.string().uuid().optional(),
})

export const beyondPageValidator = vine.create({
  ...pageFields,
  pendingOffset: pageFields.offset.clone(),
  // GET forms include blank options for "all" alongside the query string.
  reportType: vine
    .enum(researchTypes)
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
