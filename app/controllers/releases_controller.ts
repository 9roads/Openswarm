import { inject } from '@adonisjs/core'
import type { HttpContext } from '@adonisjs/core/http'
import CoordinationService from '#services/coordination_service'
import { releaseValidator } from '#validators/attempt'

export default class ReleasesController {
  @inject()
  async store({ mission, actor, request, params }: HttpContext, work: CoordinationService) {
    const input = await request.validateUsing(releaseValidator)
    return work.release(mission, actor, params.id, input.generation, input.reason)
  }
}
