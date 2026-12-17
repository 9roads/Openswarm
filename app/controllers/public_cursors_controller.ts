import type { HttpContext } from '@adonisjs/core/http'
import { changesValidator } from '#validators/discovery'

export default class PublicCursorsController {
  async show({ mission, request, response }: HttpContext) {
    await request.validateUsing(changesValidator)
    response.header('Cache-Control', 'no-store')
    return { cursor: String(mission.nextSeq) }
  }
}
