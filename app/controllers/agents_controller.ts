import { inject } from '@adonisjs/core'
import type { HttpContext } from '@adonisjs/core/http'
import { identifyParticipant } from '#abilities/main'
import Agent from '#models/agent'
import DeviceAuthorizationService from '#services/device_authorization_service'
import { agentListValidator, agentValidator } from '#validators/agent'

@inject()
export default class AgentsController {
  constructor(private devices: DeviceAuthorizationService) {}

  async index({ auth, bouncer, request, response }: HttpContext) {
    response.header('Cache-Control', 'private, no-store')
    const user = auth.use('api').getUserOrFail()
    await bouncer.authorize(identifyParticipant, user.currentAccessToken)
    const { profile } = await request.validateUsing(agentListValidator)
    const { owner, agent: device } = await this.devices.identity(
      user.id,
      user.currentAccessToken.name
    )
    return {
      owner,
      device,
      tokenExpiresAt: user.currentAccessToken.expiresAt,
      agents: await Agent.connections(user.id, device, profile),
    }
  }

  async store({ auth, bouncer, request, response }: HttpContext) {
    response.header('Cache-Control', 'private, no-store')
    const user = auth.use('api').getUserOrFail()
    await bouncer.authorize(identifyParticipant, user.currentAccessToken)
    const { profile } = await request.validateUsing(agentValidator)
    const { owner, agent: device } = await this.devices.identity(
      user.id,
      user.currentAccessToken.name
    )
    return { owner, device, agents: [await Agent.connect(user.id, device, profile)] }
  }
}
