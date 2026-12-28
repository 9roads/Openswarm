import { inject } from '@adonisjs/core'
import type { HttpContext } from '@adonisjs/core/http'
import DraftService from '#services/git/draft_service'
import { draftValidator } from '#validators/publication'

export default class ValidationsController {
  @inject()
  async store({ mission, actor, request, params, response }: HttpContext, drafts: DraftService) {
    response.header('Cache-Control', 'no-store')
    const input = await request.validateUsing(draftValidator)
    return drafts.check(mission, actor, params.id, input)
  }
}
