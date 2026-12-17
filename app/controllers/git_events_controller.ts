import { inject } from '@adonisjs/core'
import type { HttpContext } from '@adonisjs/core/http'
import { eventsValidator } from '#validators/git_event'
import ReconciliationService from '#services/git/reconciliation_service'

export default class GitEventsController {
  @inject()
  async store({ request, response }: HttpContext, recovery: ReconciliationService) {
    const { events } = await request.validateUsing(eventsValidator)
    await recovery.ingest(events)
    return response.noContent()
  }
}
