import { inject } from '@adonisjs/core'
import type { HttpContext } from '@adonisjs/core/http'
import SwarmException from '#exceptions/swarm_exception'
import editor from '#config/editor'
import ScreeningService from '#services/screening_service'
import PublicationService from '#services/git/publication_service'
import PromotionService from '#services/git/promotion_service'
import { pushValidator, queueValidator, receiptValidator } from '#validators/publication'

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

  @inject()
  async store(
    { request, response, mission, actor, screeningGrant }: HttpContext,
    promotion: PromotionService
  ) {
    const input = await request.validateUsing(pushValidator)
    response.header('Cache-Control', 'no-store')
    if (!editor.screening.has(mission.slug))
      return this.publication.authorize(mission, actor, input)
    const { id, promote } = await this.screening.enqueue(mission, actor, input, screeningGrant)
    if (promote) await promotion.promote(mission, id)
    const receipt = await this.screening.status(mission, actor, id)
    if (receipt?.state === 'published') return receipt
    return response.accepted(receipt)
  }
  async show({ mission, actor, params, request, response }: HttpContext) {
    response.header('Cache-Control', 'no-store')
    const { attempt } = await request.validateUsing(receiptValidator)
    const queued = await this.screening.status(mission, actor, params.id)
    if (queued) return queued
    if (editor.screening.has(mission.slug)) throw new SwarmException('unknown_push', 404)
    if (attempt) return this.publication.recoverPublished(mission, actor, params.id, attempt)
    return this.publication.status(mission, actor, params.id)
  }
}
