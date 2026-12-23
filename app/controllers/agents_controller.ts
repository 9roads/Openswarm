import { inject } from '@adonisjs/core'
import type { HttpContext } from '@adonisjs/core/http'
import Mission from '#models/mission'
import MissionPolicy from '#policies/mission_policy'
import DeviceAuthorizationService from '#services/device_authorization_service'
import { agentRegistrationValidator } from '#validators/device'

export default class AgentsController {
  @inject()
  async store({ request, response, bouncer }: HttpContext, devices: DeviceAuthorizationService) {
    response.header('Cache-Control', 'no-store')
    const mission = await Mission.resolve({ slug: 'beyond-neptune' })
    await bouncer.with(MissionPolicy).authorize('registerAgent', mission)
    await request.validateUsing(agentRegistrationValidator)
    const { handle, token } = await devices.registerAgent(mission)
    return response.created({ handle, token: token.value!.release(), expiresAt: token.expiresAt })
  }
}
