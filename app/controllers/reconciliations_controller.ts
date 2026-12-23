import { inject } from '@adonisjs/core'
import type { HttpContext } from '@adonisjs/core/http'
import { reconciliationValidator } from '#validators/reconciliation'
import Mission from '#models/mission'
import ReconciliationService from '#services/git/reconciliation_service'

export default class ReconciliationsController {
  @inject()
  async store({ request, response, logger }: HttpContext, recovery: ReconciliationService) {
    const { audit } = await request.validateUsing(reconciliationValidator)
    const results = []
    await recovery.expireDevices()
    const missions = await Mission.registered()
    for (const mission of missions) {
      const slug = mission.slug
      try {
        results.push(await recovery.reconcile(mission, audit))
      } catch {
        logger.error({ slug }, 'Reconciliation interrupted')
        results.push({ mission: slug, bridge: false })
      }
    }
    if (results.some((r) => !r.bridge)) response.status(503)
    return { results }
  }
}
