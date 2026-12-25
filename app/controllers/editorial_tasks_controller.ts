import { inject } from '@adonisjs/core'
import type { HttpContext } from '@adonisjs/core/http'
import ScreeningService from '#services/screening_service'
import EditorialService from '#services/editorial_service'

export default class EditorialTasksController {
  @inject()
  async index(
    { mission, actor, editorScope }: HttpContext,
    editor: EditorialService,
    screening: ScreeningService
  ) {
    if (editorScope === 'editorial') return { tasks: await editor.tasks(mission, actor) }
    const task = await screening.task(mission, actor)
    return { tasks: task ? [task] : [] }
  }
}
