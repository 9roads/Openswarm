import vine from '@vinejs/vine'
import type { Infer } from '@vinejs/vine/types'
import { researchTypes } from '#lib/protocol'
import { objectId } from '#validators/publication_fields'
import { pageFields } from '#validators/discovery'

export const sourcesValidator = vine.create({
  reading: vine
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
  oids: vine.array(objectId.clone()).minLength(1).maxLength(27).distinct(),
})

const day = vine.date({ formats: ['YYYY-MM-DD'] }).optional()
export const researchValidator = vine.withMetaData<{ scopes: string[] }>().create({
  view: vine.enum(['changes', 'reports', 'discoveries', 'journal'] as const),
  scope: vine.enum<string[]>((field) => field.meta.scopes).optional(),
  reportType: vine.enum(researchTypes).optional(),
  q: pageFields.q.clone(),
  from: day.clone(),
  until: day.clone(),
  before: vine
    .string()
    .regex(/^[1-9]\d{0,17}$/)
    .optional(),
  offset: pageFields.offset.clone(),
})
export type ResearchQuery = Infer<typeof researchValidator>
