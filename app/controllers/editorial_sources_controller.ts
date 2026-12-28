import { inject } from '@adonisjs/core'
import type { HttpContext } from '@adonisjs/core/http'
import EditorialService from '#services/editorial_service'
import { sourcesValidator } from '#validators/editorial_research'

export default class EditorialSourcesController {
  @inject()
  async store({ mission, actor, request, params }: HttpContext, editor: EditorialService) {
    const { oids, reading } = await request.validateUsing(sourcesValidator)
    return editor.select(mission, actor, params.id, oids, reading)
  }
}
