import { inject } from '@adonisjs/core'
import type { HttpContext } from '@adonisjs/core/http'
import ScreeningService from '#services/screening_service'
import EditorialService from '#services/editorial_service'

export default class EditorialTasksController {
  @inject()
  async index(
    { mission, actor }: HttpContext,
    editor: EditorialService,
    screening: ScreeningService
  ) {
    const tasks = await editor.tasks(mission, actor)
    const priority = await screening.task(mission, actor)
    return { tasks: priority ? [priority, ...tasks] : tasks }
  }
}
