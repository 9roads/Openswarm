import { inject } from '@adonisjs/core'
import type { HttpContext } from '@adonisjs/core/http'
import MissionPolicy from '#policies/mission_policy'
import ModerationService from '#services/moderation_service'
import { moderationValidator } from '#validators/moderation'
import SwarmException from '#exceptions/swarm_exception'

export default class ModerationsController {
  @inject()
  async store({ request, bouncer, mission, actor, auth }: HttpContext, service: ModerationService) {
    if (!auth.use('api').getUserOrFail().currentAccessToken.allows('moderate'))
      throw new SwarmException('missing_ability', 403)
    await bouncer.with(MissionPolicy).authorize('moderate', mission)
    return service.record(mission, actor, await request.validateUsing(moderationValidator))
  }
}
