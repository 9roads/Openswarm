import { inject } from '@adonisjs/core'
import type { HttpContext } from '@adonisjs/core/http'
import { decisionValidator } from '#validators/screening'
import PromotionService from '#services/git/promotion_service'
import ScreeningService from '#services/screening_service'
import EditorialService from '#services/editorial_service'
import { editionValidator } from '#validators/edition'

export default class EditorialSubmissionsController {
  @inject()
  async store(
    { mission, actor, request, params }: HttpContext,
    editor: EditorialService,
    screening: ScreeningService,
    promotion: PromotionService
  ) {
    if (await screening.reserved(mission, params.id)) {
      const decision = await request.validateUsing(decisionValidator)
      const result = await screening.decide(mission, actor, params.id, decision)
      if (result?.outcome === 'approved') await promotion.promote(mission, result.id)
      return { id: params.id, task: 'screening', outcome: result?.outcome }
    }
    const edition = await editionValidator.validate(request.body())
    return editor.submit(mission, actor, params.id, edition)
  }
}
