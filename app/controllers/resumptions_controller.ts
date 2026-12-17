import { inject } from '@adonisjs/core'
import type { HttpContext } from '@adonisjs/core/http'
import CoordinationService from '#services/coordination_service'

export default class ResumptionsController {
  @inject()
  async store({ mission, actor, params }: HttpContext, work: CoordinationService) {
    return work.resume(mission, actor, params.id)
  }
}
