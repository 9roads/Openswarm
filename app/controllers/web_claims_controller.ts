import { randomUUID } from 'node:crypto'
import { inject } from '@adonisjs/core'
import type { HttpContext } from '@adonisjs/core/http'
import CoordinationService from '#services/coordination_service'
import SwarmException from '#exceptions/swarm_exception'

export default class WebClaimsController {
  @inject()
  async store(
    { mission, actor, params, session, response }: HttpContext,
    work: CoordinationService
  ) {
    // Session and API agents share the owner's single slot.
    try {
      const attempt = await work.start(
        mission,
        actor,
        { key: randomUUID(), intent: 'Recheck the published evidence' },
        params.id
      )
      session.flash(
        'success',
        'Claimed. Continue in your joined repository with git swarm resume ' + attempt.id
      )
    } catch (error) {
      if (!(error instanceof SwarmException)) throw error
      session.flash(
        'error',
        error.code === 'independent_owner_required'
          ? 'Another owner must replicate your work.'
          : 'This slot is no longer available.'
      )
    }
    return response.redirect().back()
  }
}
