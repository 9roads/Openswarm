import vine from '@vinejs/vine'
import { progressChannels } from '../values/progress_channels.js'

export const connectionValidator = vine.create({ uid: vine.string().uuid() })
export const subscriptionValidator = vine.create({
  uid: vine.string().uuid(),
  channel: vine.enum(Object.values(progressChannels)),
})
