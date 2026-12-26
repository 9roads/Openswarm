import vine from '@vinejs/vine'
import type { Infer } from '@vinejs/vine/types'
import { researchLimits } from '#lib/research_tree'
import { controlFiles, generation, objectId, requestKey } from '#validators/publication_fields'

const hash = vine.string().regex(/^[0-9a-f]{64}$/)
const object = vine.object({
  oid: hash.clone(),
  size: vine.number({ strict: true }).withoutDecimals().range([1, researchLimits.object]),
})
export const filePolicy = vine.object({
  version: vine.literal(1),
  digest: hash.clone(),
})
export const manifest = vine
  .array(
    vine.object({
      path: vine.string().minLength(1).maxLength(researchLimits.path),
      mode: vine.literal('100644'),
      blob: objectId.clone(),
      sha256: hash.clone(),
      bytes: vine.number({ strict: true }).withoutDecimals().range([0, researchLimits.text]),
      lfs: object.clone().optional(),
    })
  )
  .distinct('path')
  .minLength(2)
  .maxLength(researchLimits.files)

export const completionValidator = vine.create({ state: vine.literal('complete') })

export const transferValidator = vine.create({
  key: requestKey.clone(),
  base: objectId.clone().nullable(),
  tip: objectId.clone().notSameAs('base'),
  attempt: vine.string().uuid(),
  generation: generation.clone(),
  filePolicy: filePolicy.clone(),
  manifest: manifest.clone(),
  files: controlFiles.clone(),
  available: vine.array(hash.clone()).maxLength(researchLimits.lfs).distinct(),
})
export type TransferInput = Infer<typeof transferValidator>

const transferScope = vine
  .group([
    vine.group.if((data) => data.operation === 'upload', {
      operation: vine.literal('upload'),
      transfer: vine.string().uuid(),
    }),
    vine.group.if((data) => data.operation === 'download' && !Object.hasOwn(data, 'transfer'), {
      operation: vine.literal('download'),
    }),
  ])
  .otherwise((_, field) => field.report('Use a transfer only for uploads', 'invalidScope', field))
const basic = vine.createRule((value, _, field) => {
  if (!Array.isArray(value) || value.includes('basic')) return
  field.report('Basic transfer is required', 'basicTransfer', field)
})

export const lfsCredentialValidator = vine.create(vine.object({}).merge(transferScope))

// Preserve the Git credential challenge for absent or malformed headers.
export const lfsAuthorizationValidator = vine.create({
  headers: vine.object({
    authorization: vine
      .string()
      .transform((value) => {
        const encoded = value.match(/^Basic ([a-z0-9+/=]{1,4096})$/i)?.[1]
        if (!encoded) return ''
        return (
          Buffer.from(encoded, 'base64')
            .toString('utf8')
            .match(/^openswarm-lfs:(.+)$/)?.[1] ?? ''
        )
      })
      .optional(),
  }),
})

export const lfsBatchValidator = vine.create({
  operation: vine.enum(['upload', 'download']),
  transfers: vine.array(vine.string().maxLength(64)).maxLength(16).use(basic()).optional(),
  hash_algo: vine.literal('sha256').optional(),
  ref: vine.object({ name: vine.string().maxLength(512) }).optional(),
  objects: vine.array(object.clone()).minLength(1).maxLength(researchLimits.lfs).distinct('oid'),
})
export type LfsBatch = Infer<typeof lfsBatchValidator>
