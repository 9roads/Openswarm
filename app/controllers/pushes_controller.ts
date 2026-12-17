import { inject } from '@adonisjs/core'
import type { HttpContext } from '@adonisjs/core/http'
import PublicationService from '#services/git/publication_service'
import { pushValidator } from '#validators/publication'

@inject()
export default class PushesController {
  constructor(private publication: PublicationService) {}
  async store({ request, response, mission, actor }: HttpContext) {
    const input = await request.validateUsing(pushValidator)
    response.header('Cache-Control', 'no-store')
    return this.publication.authorize(mission, actor, input)
  }
  async show({ mission, actor, params }: HttpContext) {
    return this.publication.status(mission, actor.owner, params.id)
  }
}
