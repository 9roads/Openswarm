import vine from '@vinejs/vine'
import { embeddingDimensions } from '../values/embedding.js'

const nonzero = vine.createRule((value, _, field) => {
  if (!Array.isArray(value) || value.some((n) => Math.abs(n) > 1e-6)) return
  field.report('Expected a nonzero vector', 'zeroVector', field)
})

const complete = vine.createRule((value, _, field) => {
  if (!Array.isArray(value)) return
  const size = field.meta.size
  if (value.length === size) return
  field.report('Expected one vector per input', 'batchSize', field)
})

export const embeddingValidator = vine.withMetaData<{ size: number }>().create({
  embeddings: vine
    .array(
      vine.object({
        values: vine
          .array(vine.number({ strict: true }).range([-1, 1]))
          .fixedLength(embeddingDimensions)
          .use(nonzero()),
      })
    )
    .use(complete()),
})
