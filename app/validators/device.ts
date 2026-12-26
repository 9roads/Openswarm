import vine from '@vinejs/vine'

const challenge = vine.string().regex(/^[a-f0-9]{64}$/)
export const loginPageValidator = vine.create({ challenge: challenge.clone().optional() })
export const loginValidator = vine.create({
  email: vine.string().trim().email().maxLength(254),
  password: vine.string().maxLength(256),
  challenge: challenge.clone().optional(),
})
export const deviceValidator = vine.create({ challenge: challenge.clone() })
// Require a non-simple request so cross-origin HTML forms cannot create accounts.
export const editorRegistrationValidator = vine.create({
  headers: vine.object({
    'content-type': vine.literal('application/json'),
    'authorization': vine.string().optional(),
  }),
})
export const exchangeValidator = vine.create({ verifier: challenge.clone() })
export const approvalValidator = vine.create({ moderation: vine.boolean().optional() })
