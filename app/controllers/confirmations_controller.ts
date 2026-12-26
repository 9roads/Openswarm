import { inject } from '@adonisjs/core'
import { urlFor } from '@adonisjs/core/services/url_builder'
import type { HttpContext } from '@adonisjs/core/http'
import editor from '#config/editor'
import SwarmException from '#exceptions/swarm_exception'
import PublicationService from '#services/git/publication_service'

export default class ConfirmationsController {
  @inject()
  async store({ mission, actor, params, response }: HttpContext, publication: PublicationService) {
    response.header('Cache-Control', 'private, no-store')
    if (editor.screening.has(mission.slug)) throw new SwarmException('screening_required')
    const receipt = await publication.finalize(mission, params.id, actor)
    if (receipt.state === 'published') return receipt
    if (['held', 'rejected', 'unattributed'].includes(String(receipt.state)))
      return response.conflict(receipt)
    return response.accepted({
      ...receipt,
      status: urlFor('missions.status', { mission: mission.slug, id: params.id }),
    })
  }
}
