import { inject } from '@adonisjs/core'
import type { HttpContext } from '@adonisjs/core/http'
import BeyondTransformer from './transformers/beyond_transformer.js'
import BeyondJournalService from './beyond_journal_service.js'

export default class ProgressController {
  @inject()
  async show({ mission, inertia, response }: HttpContext, journal: BeyondJournalService) {
    response.header('Cache-Control', 'no-store')
    return inertia.render('missions/beyond-neptune/index', {
      data: async () => BeyondTransformer.transform(await journal.progress(mission)),
    })
  }
}
