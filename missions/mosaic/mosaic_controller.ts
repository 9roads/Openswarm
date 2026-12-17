import { inject } from '@adonisjs/core'
import type { HttpContext } from '@adonisjs/core/http'
import MissionPolicy from '#policies/mission_policy'
import DiscoveryService from '#services/discovery_service'
import MissionTransformer from '#transformers/mission_transformer'
import { pageValidator } from '#validators/discovery'
import { clues } from './clues.js'

export default class MosaicController {
  @inject()
  async index({ request, inertia, mission, bouncer }: HttpContext, discovery: DiscoveryService) {
    const input = await request.validateUsing(pageValidator)
    let current: ReturnType<typeof discovery.page> | undefined
    const page = () => (current ??= discovery.page(mission, input))
    return inertia.render('missions/mosaic/index', {
      data: async () =>
        MissionTransformer.transform(
          await page(),
          await bouncer.with(MissionPolicy).allows('contribute', mission)
        ),
      clues,
      rows: async () => {
        const { selection } = await page()
        return selection?.evidence?.rows ?? Array<string>(5).fill('00000')
      },
    })
  }
}
