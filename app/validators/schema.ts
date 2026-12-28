import vine from '@vinejs/vine'

export const schemaValidator = vine.create({
  variant: vine
    .string()
    .maxLength(48)
    .regex(/^[A-Za-z0-9-]+$/)
    .optional(),
})
