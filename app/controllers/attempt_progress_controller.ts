import { inject } from '@adonisjs/core'
import type { HttpContext } from '@adonisjs/core/http'
import CoordinationService from '#services/coordination_service'
import { progressValidator } from '#validators/attempt'

export default class AttemptProgressController {
  @inject()
  async store({ mission, actor, request, params }: HttpContext, work: CoordinationService) {
    const { generation, progress } = await request.validateUsing(progressValidator)
    return work.progress(mission, actor, params.id, generation, progress)
  }
}
