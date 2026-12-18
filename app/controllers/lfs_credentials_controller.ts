import { inject } from '@adonisjs/core'
import type { HttpContext } from '@adonisjs/core/http'
import SwarmException from '#exceptions/swarm_exception'
import LfsTransferService from '#services/lfs_transfer_service'
import LfsAccessService from '#services/lfs_access_service'
import { lfsCredentialValidator } from '#validators/lfs'

export default class LfsCredentialsController {
  @inject()
  async store(
    { mission, actor, auth, request, response }: HttpContext,
    transfers: LfsTransferService,
    access: LfsAccessService
  ) {
    response.header('Cache-Control', 'no-store')
    const input = await request.validateUsing(lfsCredentialValidator)
    const { filePolicy } = await mission.service()
    if (!filePolicy) throw new SwarmException('lfs_unavailable', 404)
    if (input.operation === 'upload') await transfers.uploads(mission, actor, input.transfer)
    const token = Number(auth.use('api').getUserOrFail().currentAccessToken.identifier)
    return access.issue({ ...actor, token, mission: mission.slug, ...input })
  }
}
