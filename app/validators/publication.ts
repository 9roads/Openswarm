import vine from '@vinejs/vine'
import { kinds, limits, oidPattern, relations, secretPattern } from '#lib/protocol'
import type { Infer } from '@vinejs/vine/types'

const safeText = vine.createRule((value, _, field) => {
  if (typeof value !== 'string') return
  if (!secretPattern.test(value) && !/[\p{Cs}\p{Cc}]/u.test(value)) return
  field.report('Remove credentials and control characters', 'unsafeText', field)
})
export const publicText = vine.string().trim().use(safeText())
export const requestKey = vine.string().regex(/^[A-Za-z0-9._-]{8,100}$/)
export const objectId = vine.string().regex(oidPattern)
export const generation = vine.number({ strict: true }).withoutDecimals().range([1, 2147483647])
export const pushValidator = vine.create({
  key: requestKey.clone(),
  base: objectId.clone(),
  tip: objectId.clone(),
  attempt: vine.string().uuid(),
  generation: generation.clone(),
  complete: vine.boolean({ strict: true }).optional(),
})
export type PushRequest = Infer<typeof pushValidator>

const repositoryScope = vine.createRule((_, __, field) => {
  if (!Object.hasOwn(field.parent, 'mission')) return
  field.report('The repository determines the mission', 'unexpectedScope', field)
})
export const admissionValidator = vine.create({
  repo: vine
    .string()
    .regex(/^[a-z0-9-]+\/[a-z0-9-]+$/)
    .use(repositoryScope()),
  push: vine.string().uuid(),
  base: objectId.clone(),
  tip: objectId.clone(),
  tree: vine.string().regex(/^[0-9a-f]{64}$/),
  commit: vine.string().maxLength(limits.record),
  bytes: vine.number({ strict: true }).withoutDecimals().range([32, limits.pack]),
  files: vine.record(vine.string().minLength(2).maxLength(limits.record)).minLength(2).maxLength(4),
})
export type Admission = Infer<typeof admissionValidator>

const recordLinks = vine.createRule((value, _, field) => {
  if (!Array.isArray(value)) return
  const { kind } = field.parent
  const verifies = value.filter((link) => link?.relation === 'verifies')
  if (
    verifies.length !== (kind === 'verification' ? 1 : 0) ||
    (kind === 'correction' && !value.some((link) => link?.relation === 'corrects')) ||
    (kind === 'dispute' && !value.some((link) => link?.relation === 'refutes'))
  )
    field.report('Links do not match the record kind', 'invalidLinks', field)
})

export const recordValidator = vine.create({
  v: vine.literal(1),
  kind: vine.enum(kinds),
  scope: vine.string().minLength(1).maxLength(48),
  summary: vine.string().minLength(1).maxLength(480).regex(/\S/),
  title: vine.string().minLength(1).maxLength(120).optional(),
  tags: vine
    .array(vine.string().regex(/^[a-z0-9-]{1,32}$/))
    .distinct()
    .maxLength(8)
    .optional(),
  score: vine.number({ strict: true }).optional(),
  links: vine
    .array(
      vine.object({
        target: objectId.clone(),
        relation: vine.enum(relations),
        why: vine.string().minLength(1).maxLength(160).regex(/\S/),
      })
    )
    .maxLength(16)
    .distinct(['target', 'relation'])
    .use(recordLinks()),
})
