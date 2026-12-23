import { inject } from '@adonisjs/core'
import type { HttpContext } from '@adonisjs/core/http'
import EditorialService from '#services/editorial_service'
import { editionValidator } from '#validators/edition'

export default class EditorialSubmissionsController {
  @inject()
  async store({ mission, actor, request, params }: HttpContext, editor: EditorialService) {
    const edition = await editionValidator.validate(request.body())
    return editor.submit(mission, actor, params.id, edition)
  }
}
