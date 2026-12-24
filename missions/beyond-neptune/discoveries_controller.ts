import { inject } from '@adonisjs/core'
import type { HttpContext } from '@adonisjs/core/http'
import BeyondTransformer from '#transformers/beyond_transformer'
import BeyondJournalService from './beyond_journal_service.js'
import { beyondPageValidator } from '#validators/beyond_journal'

export default class DiscoveriesController {
  @inject()
  async index({ mission, inertia, response, request }: HttpContext, journal: BeyondJournalService) {
    const input = await request.validateUsing(beyondPageValidator)
    response.header('Cache-Control', 'no-store')
    // A submitted search can include blank filters to request all claims.
    if (!Object.keys(request.qs()).length)
      return inertia.render('missions/beyond-neptune/finds', {
        data: async () =>
          BeyondTransformer.transform(await journal.finds(mission)).useVariant('forFinds'),
      })
    return inertia.render('missions/beyond-neptune/discoveries', {
      data: async () =>
        BeyondTransformer.transform(await journal.discoveries(mission, input)).useVariant(
          'forDiscoveries'
        ),
    })
  }
}
