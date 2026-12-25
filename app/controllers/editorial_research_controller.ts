import { inject } from '@adonisjs/core'
import type { HttpContext } from '@adonisjs/core/http'
import EditorialService from '#services/editorial_service'
import { researchValidator } from '#validators/editorial_research'

export default class EditorialResearchController {
  @inject()
  async index({ mission, actor, request, params }: HttpContext, editor: EditorialService) {
    const { scopes } = await mission.service()
    const query = await request.validateUsing(researchValidator, { meta: { scopes } })
    return editor.research(mission, actor, params.id, query)
  }
}
