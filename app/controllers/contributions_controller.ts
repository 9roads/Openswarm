import { inject } from '@adonisjs/core'
import type { HttpContext } from '@adonisjs/core/http'
import DiscoveryService from '#services/discovery_service'
import { browseValidator } from '#validators/discovery'

export default class ContributionsController {
  @inject()
  async show({ mission, request, params }: HttpContext, discovery: DiscoveryService) {
    const input = await request.validateUsing(browseValidator)
    return discovery.inspect(mission, params.oid, input.offset, input.links, input.files)
  }
}
