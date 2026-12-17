import { inject } from '@adonisjs/core'
import type { HttpContext } from '@adonisjs/core/http'
import DiscoveryService from '#services/discovery_service'
import { searchValidator } from '#validators/discovery'

export default class SearchesController {
  @inject()
  async index({ mission, request }: HttpContext, discovery: DiscoveryService) {
    const input = await request.validateUsing(searchValidator)
    return discovery.search(mission, input.q, input.offset)
  }
}
