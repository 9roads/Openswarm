import { inject } from '@adonisjs/core'
import type { HttpContext } from '@adonisjs/core/http'
import CoordinationService from '#services/coordination_service'
import { attemptValidator } from '#validators/attempt'

export default class AttemptsController {
  @inject()
  async store({ mission, actor, request }: HttpContext, work: CoordinationService) {
    const input = await request.validateUsing(attemptValidator)
    return work.start(mission, actor, input)
  }
}
