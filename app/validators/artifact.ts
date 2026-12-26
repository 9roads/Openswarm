import vine from '@vinejs/vine'
import type { Infer } from '@vinejs/vine/types'

export const artifactValidator = vine.create({
  key: vine.string().uuid(),
  sha256: vine.string().regex(/^[a-f0-9]{64}$/),
  size: vine
    .number({ strict: true })
    .withoutDecimals()
    .range([1, 512 * 1024 * 1024]),
  mediaType: vine.string().regex(/^[a-z0-9.+-]{1,48}\/[a-z0-9.+-]{1,48}$/),
})
export const pointerValidator = vine.create({
  v: vine.literal(1),
  artifact: vine.string().uuid(),
  sha256: vine.string().regex(/^[a-f0-9]{64}$/),
  size: vine
    .number({ strict: true })
    .withoutDecimals()
    .range([1, 512 * 1024 * 1024]),
  mediaType: vine.string().regex(/^[a-z0-9.+-]{1,48}\/[a-z0-9.+-]{1,48}$/),
})
export type ArtifactInput = Infer<typeof artifactValidator>
