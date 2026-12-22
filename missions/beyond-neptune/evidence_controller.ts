import { inject } from '@adonisjs/core'
import type { HttpContext } from '@adonisjs/core/http'
import BeyondTransformer from '#transformers/beyond_transformer'
import BeyondJournalService from './beyond_journal_service.js'
import { beyondPageValidator } from '#validators/beyond_journal'

export default class EvidenceController {
  @inject()
  async show(
    { mission, inertia, response, request, params }: HttpContext,
    journal: BeyondJournalService
  ) {
    const input = await request.validateUsing(beyondPageValidator)
    response.header('Cache-Control', 'no-store')
    return inertia.render('missions/beyond-neptune/evidence', {
      data: async () =>
        BeyondTransformer.transform(await journal.evidence(mission, params.oid, input)).useVariant(
          'forEvidence'
        ),
    })
  }
}
