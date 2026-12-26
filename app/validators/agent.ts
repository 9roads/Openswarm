import vine from '@vinejs/vine'
import { agentName } from '#lib/protocol'

export const agentValidator = vine.create({ profile: vine.string().regex(agentName) })
export const agentListValidator = vine.create({
  profile: vine.string().regex(agentName).optional(),
})
export const agentHeaderValidator = vine.create({
  headers: vine.object({ 'x-openswarm-agent': vine.string().uuid().optional() }),
})
