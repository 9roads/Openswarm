import vine from '@vinejs/vine'
import type { Infer } from '@vinejs/vine/types'
import { objectId } from '#validators/publication'

const offset = vine.number().withoutDecimals().range([0, 10000000]).optional()
export const searchValidator = vine.create({
  q: vine
    .string()
    .trim()
    .maxLength(180)
    .regex(/^[^\p{Cc}\p{Cs}]*$/u)
    .minLength(1),
  offset: offset.clone(),
})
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
