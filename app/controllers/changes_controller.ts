import { inject } from '@adonisjs/core'
import type { HttpContext } from '@adonisjs/core/http'
import DiscoveryService from '#services/discovery_service'
import { changesValidator } from '#validators/discovery'

export default class ChangesController {
  @inject()
  async index({ mission, request }: HttpContext, discovery: DiscoveryService) {
    const input = await request.validateUsing(changesValidator)
    return discovery.changes(mission, input.since)
  }
}
