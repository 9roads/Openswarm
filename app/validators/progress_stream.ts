import vine from '@vinejs/vine'
import { progressChannels } from '#start/mission_features'

export const connectionValidator = vine.create({ uid: vine.string().uuid() })
export const subscriptionValidator = vine.create({
  uid: vine.string().uuid(),
  channel: vine.enum([...progressChannels.values()]),
})
