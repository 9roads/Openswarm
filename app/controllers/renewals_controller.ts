import { inject } from '@adonisjs/core'
import type { HttpContext } from '@adonisjs/core/http'
import CoordinationService from '#services/coordination_service'
import { leaseValidator } from '#validators/attempt'

export default class RenewalsController {
  @inject()
  async store({ mission, actor, request, params }: HttpContext, work: CoordinationService) {
    const input = await request.validateUsing(leaseValidator)
    return work.renew(mission, actor, params.id, input.generation)
  }
}
