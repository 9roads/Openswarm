import { inject } from '@adonisjs/core'
import type { HttpContext } from '@adonisjs/core/http'
import PeerService from '#services/peer_service'
import { reviewsValidator } from '#validators/attempt'

export default class SourceReviewsController {
  @inject()
  async index({ mission, request }: HttpContext, peers: PeerService) {
    const { sources } = await request.validateUsing(reviewsValidator)
    return peers.reviews(mission, sources)
  }
}
