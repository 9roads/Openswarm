import { inject } from '@adonisjs/core'
import type { HttpContext } from '@adonisjs/core/http'
import SwarmException from '#exceptions/swarm_exception'
import editor from '#config/editor'
import ScreeningService from '#services/screening_service'
import PublicationService from '#services/git/publication_service'
import { pushValidator, queueValidator } from '#validators/publication'

@inject()
export default class PushesController {
  constructor(
    private publication: PublicationService,
    private screening: ScreeningService
  ) {}
  async index({ mission, actor, request, response }: HttpContext) {
    response.header('Cache-Control', 'no-store')
    const { attempt } = await request.validateUsing(queueValidator)
    return this.screening.history(mission, actor, attempt)
  }

  async store({ request, response, mission, actor }: HttpContext) {
    const input = await request.validateUsing(pushValidator)
    response.header('Cache-Control', 'no-store')
    if (editor.screening.has(mission.slug))
      return response.accepted(await this.screening.enqueue(mission, actor, input))
    return this.publication.authorize(mission, actor, input)
  }
  async show({ mission, actor, params, response }: HttpContext) {
    response.header('Cache-Control', 'no-store')
    const queued = await this.screening.status(mission, actor, params.id)
    if (queued) return queued
    if (editor.screening.has(mission.slug)) throw new SwarmException('unknown_push', 404)
    return this.publication.status(mission, actor.owner, params.id)
  }
}
