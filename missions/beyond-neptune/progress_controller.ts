import { inject } from '@adonisjs/core'
import type { HttpContext } from '@adonisjs/core/http'
import { appUrl } from '#config/app'
import BeyondTransformer from '#transformers/beyond_transformer'
import BeyondJournalService from './beyond_journal_service.js'

export default class ProgressController {
  @inject()
  async show({ mission, inertia, response }: HttpContext, journal: BeyondJournalService) {
    response.header('Cache-Control', 'no-store')
    return inertia.render('missions/beyond-neptune/index', {
      swarmOrigin: () => new URL(appUrl).origin,
      data: async () => BeyondTransformer.transform(await journal.progress(mission)),
    })
  }
}
