import { inject } from '@adonisjs/core'
import type { HttpContext } from '@adonisjs/core/http'
import EditorialService from '#services/editorial_service'
import { reservationValidator } from '#validators/edition'

@inject()
export default class EditorialReservationsController {
  constructor(private editor: EditorialService) {}

  async store({ mission, actor, request, response }: HttpContext) {
    const { task } = await request.validateUsing(reservationValidator)
    const work = await this.editor.reserve(mission, actor, task)
    return work ? response.created(work) : response.noContent()
  }

  async destroy({ mission, actor, params, response }: HttpContext) {
    await this.editor.release(mission, actor, params.id)
    return response.noContent()
  }
}
