import { inject } from '@adonisjs/core'
import type { HttpContext } from '@adonisjs/core/http'
import SwarmException from '#exceptions/swarm_exception'
import LfsBatchService from '#services/lfs_batch_service'
import { lfsBatchValidator } from '#validators/lfs'

export default class LfsBatchesController {
  @inject()
  async store({ mission, lfsGrant, request, response }: HttpContext, batches: LfsBatchService) {
    response.header('Cache-Control', 'no-store')
    response.type('application/vnd.git-lfs+json')
    if (!request.is(['application/vnd.git-lfs+json', 'application/json']))
      throw new SwarmException('lfs_media_type', 415)
    const input = await request.validateUsing(lfsBatchValidator)
    return batches.actions(mission, lfsGrant, input)
  }
}
