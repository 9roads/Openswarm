import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'
import participant from '#config/participant'
import SwarmException from '#exceptions/swarm_exception'
import beyond from './config.js'
import BeyondTransformer from './transformers/beyond_transformer.js'

export default class SiteMiddleware {
  share({ inertia }: HttpContext) {
    return {
      swarmPrompt: inertia.always(
        BeyondTransformer.joinPrompt(participant.origin, participant.release)
      ),
    }
  }

  async handle(ctx: HttpContext, next: NextFn) {
    const { inertia, route, view, response } = ctx
    view.share({ title: beyond.name, description: beyond.summary })
    if (!beyond.enabled) {
      if (route?.name !== 'home') throw new SwarmException('unknown_mission', 404)
      response.header('Cache-Control', 'no-store')
      // flow-allow response.md — Short-circuiting middleware skips the route
      // handler that normally sends the Inertia result.
      return response.send(await inertia.render('missions/beyond-neptune/offline', {}))
    }

    inertia.share(this.share(ctx))
    return next()
  }
}
