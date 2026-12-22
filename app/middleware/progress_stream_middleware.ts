import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'
import Mission from '#models/mission'
import { connectionValidator, subscriptionValidator } from '#validators/progress_stream'
import { digest } from '#lib/protocol'

export default class ProgressStreamMiddleware {
  async handle({ request, response, session }: HttpContext, next: NextFn) {
    if (request.method() === 'GET') {
      const { uid } = await request.validateUsing(connectionValidator)
      const missions = await Mission.registered()
      if (!missions.some((m) => m.progressChannel)) return response.notFound()
      // Transmit addresses streams by UID. Bind it to this session on all
      // three routes so a copied address cannot change another tab's channel.
      request.updateQs({ uid: digest(session.sessionId + ':' + uid) })
      // Transmit sets the stream's no-store, no-transform and no-buffering headers.
      return next()
    }
    const { uid, channel } = await request.validateUsing(subscriptionValidator)
    request.updateQs({})
    request.updateBody({ uid: digest(session.sessionId + ':' + uid), channel })
    return next()
  }
}
