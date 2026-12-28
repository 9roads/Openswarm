import { inject } from '@adonisjs/core'
import type { HttpContext } from '@adonisjs/core/http'
import SearchService from '#services/search_service'
import { searchValidator } from '#validators/discovery'

export default class SearchesController {
  @inject()
  async index({ mission, request }: HttpContext, search: SearchService) {
    const { scopes } = await mission.service()
    const input = await request.validateUsing(searchValidator, { meta: { scopes } })
    return search.search(mission, input)
  }
}
