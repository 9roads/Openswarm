import { inject } from '@adonisjs/core'
import type { HttpContext } from '@adonisjs/core/http'
import DiscoveryService from '#services/discovery_service'
import MissionTransformer from '#transformers/mission_transformer'
import { pageValidator } from '#validators/discovery'

export default class NeptuneController {
  @inject()
  async index({ request, inertia, mission, auth }: HttpContext, discovery: DiscoveryService) {
    const input = await request.validateUsing(pageValidator)
    return inertia.render('missions/neptune/index', {
      data: async () =>
        MissionTransformer.transform(
          await discovery.page(mission, input, auth.user?.id.toString())
        ),
    })
  }
}
