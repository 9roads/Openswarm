import { inject } from '@adonisjs/core'
import type { HttpContext } from '@adonisjs/core/http'
import DiscoveryService from '#services/discovery_service'
import { explorationValidator } from '#validators/discovery'

export default class ExplorationsController {
  @inject()
  async index({ mission, request, actor }: HttpContext, discovery: DiscoveryService) {
    const input = await request.validateUsing(explorationValidator)
    return discovery.explore(mission, input.offset, actor.agent, actor.owner, input.checks)
  }
}
