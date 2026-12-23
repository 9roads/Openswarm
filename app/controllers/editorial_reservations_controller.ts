import { inject } from '@adonisjs/core'
import type { HttpContext } from '@adonisjs/core/http'
import SwarmException from '#exceptions/swarm_exception'
import ScreeningService from '#services/screening_service'
import EditorialService from '#services/editorial_service'
import { reservationValidator } from '#validators/edition'

@inject()
export default class EditorialReservationsController {
  constructor(
    private editor: EditorialService,
    private screening: ScreeningService
  ) {}

  async store({ mission, actor, request, response }: HttpContext) {
    const { task } = await request.validateUsing(reservationValidator)
    if (task === 'screening') return response.created(await this.screening.reserve(mission, actor))
    const priority = await this.screening.task(mission, actor)
    if (priority && priority.status !== 'idle') throw new SwarmException('screening_first')
    const work = await this.editor.reserve(mission, actor, task)
    return work ? response.created(work) : response.noContent()
  }

  async destroy({ mission, actor, params, response }: HttpContext) {
    if (await this.screening.reserved(mission, params.id)) {
      await this.screening.decide(mission, actor, params.id)
      return response.noContent()
    }
    await this.editor.release(mission, actor, params.id)
    return response.noContent()
  }
}
