import { inject } from '@adonisjs/core'
import type { HttpContext } from '@adonisjs/core/http'
import BeyondTransformer from './transformers/beyond_transformer.js'
import BeyondJournalService from './beyond_journal_service.js'
import { updatesValidator } from './journal_validator.js'

export default class HistoryController {
  @inject()
  async index({ mission, inertia, response, request }: HttpContext, journal: BeyondJournalService) {
    const input = await request.validateUsing(updatesValidator)
    response.header('Cache-Control', 'no-store')
    return inertia.render('missions/beyond-neptune/updates', {
      data: async () =>
        BeyondTransformer.transform(await journal.history(mission, input)).useVariant('forHistory'),
    })
  }
}
