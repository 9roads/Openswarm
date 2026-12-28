import vine from '@vinejs/vine'
import type { Infer } from '@vinejs/vine/types'
import { objectId } from '#validators/publication'
import { relations, researchTypes } from '#lib/protocol'

const offset = vine.number().withoutDecimals().range([0, 10000000]).optional()
export const searchValidator = vine.withMetaData<{ scopes: string[] }>().create({
  q: vine
    .string()
    .trim()
    .maxLength(180)
    .regex(/^[^\p{Cc}\p{Cs}]*$/u)
    .minLength(1)
    .optional(),
  scope: vine.enum<string[]>((field) => field.meta.scopes).optional(),
  type: vine.enum(researchTypes).optional(),
  sort: vine.enum(['newest', 'oldest'] as const).optional(),
  disputed: vine.boolean().optional(),
  replicated: vine.boolean().optional(),
  gaps: vine.boolean().optional(),
  untested: vine.boolean().optional(),
  conflicting: vine.boolean().optional(),
  inactive: vine.boolean().optional(),
  unverified: vine.boolean().optional(),
  offset: offset.clone(),
})
export type SearchInput = Infer<typeof searchValidator>

export const timelineValidator = vine.create({ offset: offset.clone() })
export const graphValidator = vine.create({
  depth: vine.number().withoutDecimals().range([1, 3]).optional(),
  direction: vine.enum(['ancestors', 'descendants', 'both'] as const).optional(),
  relation: vine.enum(['base', ...relations] as const).optional(),
  offset: offset.clone(),
})
export type GraphInput = Infer<typeof graphValidator>

export const compareValidator = vine.create({
  oids: vine.array(objectId.clone()).minLength(2).maxLength(4).distinct(),
  offset: offset.clone(),
})
export const explorationPercentValidator = vine.create(vine.string().regex(/^(?:100|[1-9]?[0-9])$/))
export const explorationValidator = vine.create({
  offset: offset.clone(),
  checks: vine
    .string()
    .maxLength(204)
    .regex(/^(?:start|[0-9a-f]{40})(?:\.[0-9a-f]{40}){1,4}$/)
    .optional(),
})
export const browseValidator = vine.create({
  offset: offset.clone(),
  links: offset.clone(),
  files: offset.clone(),
})
export const pageFields = {
  oid: objectId.clone().optional(),
  q: vine
    .string()
    .trim()
    .maxLength(180)
    .regex(/^[^\p{Cc}\p{Cs}]*$/u)
    .optional(),
  links: offset.clone(),
  backlinks: offset.clone(),
  files: offset.clone(),
  offset: offset.clone(),
}
export const pageValidator = vine.create(pageFields)
export type PageInput = Infer<typeof pageValidator>
export const changesValidator = vine.create({
  since: vine
    .string()
    .regex(/^(0|[1-9]\d{0,17})$/)
    .optional(),
})
