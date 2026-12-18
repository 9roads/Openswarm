import { inject } from '@adonisjs/core'
import type { HttpContext } from '@adonisjs/core/http'
import LfsTransferService from '#services/lfs_transfer_service'
import { completionValidator, transferValidator } from '#validators/lfs'

@inject()
export default class TransfersController {
  constructor(private transfers: LfsTransferService) {}
  async store({ mission, actor, request, response }: HttpContext) {
    response.header('Cache-Control', 'no-store')
    const input = await request.validateUsing(transferValidator)
    return this.transfers.prepare(mission, actor, input)
  }

  async update({ mission, actor, params, request, response }: HttpContext) {
    response.header('Cache-Control', 'no-store')
    await request.validateUsing(completionValidator)
    const result = await this.transfers.complete(mission, actor, params.id)
    if (result.state === 'verifying') return response.accepted(result)
    return result
  }

  async show({ mission, actor, params, response }: HttpContext) {
    response.header('Cache-Control', 'no-store')
    return this.transfers.status(mission, actor, params.id)
  }
}
