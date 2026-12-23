import { inject } from '@adonisjs/core'
import type { HttpContext } from '@adonisjs/core/http'
import EditorialService from '#services/editorial_service'

export default class EditorialTasksController {
  @inject()
  async index({ mission, actor }: HttpContext, editor: EditorialService) {
    return { tasks: await editor.tasks(mission, actor) }
  }
}
