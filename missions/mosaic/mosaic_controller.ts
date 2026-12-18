import { inject } from '@adonisjs/core'
import type { HttpContext } from '@adonisjs/core/http'
import DiscoveryService from '#services/discovery_service'
import MissionTransformer from '#transformers/mission_transformer'
import { pageValidator } from '#validators/discovery'
import { clues } from './clues.js'

export default class MosaicController {
  @inject()
  async index({ request, inertia, mission, auth }: HttpContext, discovery: DiscoveryService) {
    const input = await request.validateUsing(pageValidator)
    let current: ReturnType<typeof discovery.page> | undefined
    const page = () => (current ??= discovery.page(mission, input, auth.user?.id.toString()))
    return inertia.render('missions/mosaic/index', {
      data: async () => MissionTransformer.transform(await page()),
      clues,
      rows: async () => {
        const { selection } = await page()
        return selection?.evidence?.rows ?? Array<string>(5).fill('00000')
      },
    })
  }
}
