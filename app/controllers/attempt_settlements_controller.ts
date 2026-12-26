import { inject } from '@adonisjs/core'
import type { HttpContext } from '@adonisjs/core/http'
import CoordinationService from '#services/coordination_service'
import { settlementValidator } from '#validators/attempt'

export default class AttemptSettlementsController {
  @inject()
  async show(
    { mission, actor, params, request, response }: HttpContext,
    work: CoordinationService
  ) {
    response.header('Cache-Control', 'private, no-store')
    const input = await request.validateUsing(settlementValidator)
    return work.settlement(mission, actor, params.id, input)
  }
}
