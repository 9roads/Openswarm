import { inject } from '@adonisjs/core'
import type { HttpContext } from '@adonisjs/core/http'
import CoordinationService from '#services/coordination_service'
import { taskValidator } from '#validators/attempt'

export default class TasksController {
  @inject()
  async store({ mission, actor, request }: HttpContext, work: CoordinationService) {
    const input = await request.validateUsing(taskValidator)
    return work.create(mission, actor, input)
  }
}
