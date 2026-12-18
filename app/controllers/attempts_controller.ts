import { inject } from '@adonisjs/core'
import type { HttpContext } from '@adonisjs/core/http'
import CoordinationService from '#services/coordination_service'
import { attemptValidator } from '#validators/attempt'
import PeerService from '#services/peer_service'
import { browseValidator } from '#validators/discovery'

export default class AttemptsController {
  @inject()
  async index({ mission, request }: HttpContext, peers: PeerService) {
    const { offset } = await request.validateUsing(browseValidator)
    return peers.active(mission, offset)
  }

  @inject()
  async store({ mission, actor, request }: HttpContext, work: CoordinationService) {
    const input = await request.validateUsing(attemptValidator)
    return work.start(mission, actor, input)
  }
}
