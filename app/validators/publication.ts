import PublicationTypes from '../git/publication_types.js'
import RecordMetadata from '#lib/record_metadata'
import vine from '@vinejs/vine'
import { controlFiles, generation, objectId, requestKey } from '#validators/publication_fields'
export { generation, objectId, requestKey }
import { filePolicy, manifest } from '#validators/lfs'
import { researchTypes, limits, relations, secretPattern } from '#lib/protocol'
import type { Infer } from '@vinejs/vine/types'

const safeText = vine.createRule((value, _, field) => {
  if (typeof value !== 'string') return
  if (!secretPattern.test(value) && !/[\p{Cs}\p{Cc}]/u.test(value)) return
  field.report('Remove credentials and control characters', 'unsafeText', field)
})
export const publicText = vine.string().trim().use(safeText())
export const queueValidator = vine.create({ attempt: vine.string().uuid() })
export const receiptValidator = vine.create({ attempt: vine.string().uuid().optional() })
export const pushValidator = vine.create({
  snapshot: vine
    .object({
      commit: vine.string().minLength(1).maxLength(limits.record),
      files: vine
        .record(vine.string().maxLength(128 * 1024))
        .minLength(2)
        .maxLength(24),
    })
    .optional(),
  key: requestKey.clone(),
  base: objectId.clone().nullable(),
  tip: objectId.clone().notSameAs('base'),
  attempt: vine.string().uuid(),
  generation: generation.clone(),
  complete: vine.boolean({ strict: true }).optional(),
})
export type PushRequest = Infer<typeof pushValidator>

const repositoryScope = vine.createRule((_, __, field) => {
  if (!Object.hasOwn(field.parent, 'mission')) return
  field.report('The repository determines the mission', 'unexpectedScope', field)
})
const snapshotFields = {
  base: objectId.clone().nullable(),
  tip: objectId.clone(),
  tree: vine.string().regex(/^[0-9a-f]{64}$/),
  commit: vine.string().maxLength(limits.record),
  manifest: manifest.clone().optional(),
  filePolicy: filePolicy.clone().optional(),
  files: controlFiles.clone(),
}

export const draftValidator = vine.create({
  generation: generation.clone(),
  base: objectId.clone().nullable(),
  files: controlFiles.clone(),
  manifest: manifest.clone().optional(),
  filePolicy: filePolicy.clone().optional(),
})
export type Draft = Infer<typeof draftValidator>

export const snapshotValidator = vine.create(snapshotFields)
export const admissionValidator = vine.create({
  ...snapshotFields,
  repo: vine
    .string()
    .regex(/^[a-z0-9-]+\/[a-z0-9-]+$/)
    .use(repositoryScope()),
  push: vine.string().uuid(),
  bytes: vine.number({ strict: true }).withoutDecimals().range([32, limits.pack]),
})
export type Admission = Infer<typeof admissionValidator>

const safeMetadata = vine.createRule((value, _, field) => {
  if (new RecordMetadata(value).valid) return
  field.report('Unsafe or oversized metadata', 'invalidMetadata', field)
})

const compatibleTypes = vine.createRule((value, _, field) => {
  if (!Array.isArray(value) || new PublicationTypes(value).valid) return
  field.report('Incompatible publication types', 'incompatibleTypes', field)
})

const recordLinks = vine.createRule((value, _, field) => {
  if (!Array.isArray(value)) return
  if (!Array.isArray(field.parent.types)) return
  const kind = new PublicationTypes(field.parent.types).role
  const verifies = value.filter((link) => link?.relation === 'verifies')
  if (
    (value.some((link) => link?.relation === 'tests') && !['result', 'failure'].includes(kind)) ||
    verifies.length !== (kind === 'verification' ? 1 : 0) ||
    (kind === 'correction' && !value.some((link) => link?.relation === 'corrects')) ||
    (kind === 'dispute' && !value.some((link) => link?.relation === 'refutes'))
  )
    field.report('Links do not match the publication types', 'invalidLinks', field)
})

export const recordValidator = vine.create({
  v: vine.literal(1),
  types: vine
    .array(vine.enum(researchTypes))
    .minLength(1)
    .maxLength(researchTypes.length)
    .distinct()
    .use(compatibleTypes()),
  scope: vine.string().minLength(1).maxLength(48),
  summary: vine.string().minLength(1).maxLength(480).regex(/\S/),
  title: vine.string().minLength(1).maxLength(120).optional(),
  tags: vine
    .array(vine.string().regex(/^[a-z0-9-]{1,32}$/))
    .distinct()
    .maxLength(8)
    .optional(),
  metadata: vine.record(vine.any().nullable()).use(safeMetadata()).optional(),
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
