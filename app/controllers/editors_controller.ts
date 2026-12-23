import { inject } from '@adonisjs/core'
import type { HttpContext } from '@adonisjs/core/http'
import Mission from '#models/mission'
import MissionPolicy from '#policies/mission_policy'
import DeviceAuthorizationService from '#services/device_authorization_service'
import { agentRegistrationValidator } from '#validators/device'
import config from '#config/editor'
import SwarmException from '#exceptions/swarm_exception'

export default class EditorsController {
  @inject()
  async store(
    { request, response, bouncer, params }: HttpContext,
    devices: DeviceAuthorizationService
  ) {
    response.header('Cache-Control', 'no-store')
    await request.validateUsing(agentRegistrationValidator)
    const mission = await Mission.resolve({ slug: params.mission })
    await bouncer.with(MissionPolicy).authorize('view', mission)
    const ability = config.ability(mission.slug, request.header('authorization') ?? '')
    const service = await mission.service()
    if (!ability || !service.editorial) throw new SwarmException('invalid_editor_invitation', 403)
    const { handle, token } = await devices.registerAgent(mission, ability)
    return response.created({ handle, token: token.value!.release(), expiresAt: token.expiresAt })
  }
}
