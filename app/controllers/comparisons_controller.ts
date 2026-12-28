import { inject } from '@adonisjs/core'
import type { HttpContext } from '@adonisjs/core/http'
import ResearchGraphService from '#services/research_graph_service'
import { compareValidator } from '#validators/discovery'

export default class ComparisonsController {
  @inject()
  async index({ mission, request }: HttpContext, graph: ResearchGraphService) {
    const { oids, offset } = await request.validateUsing(compareValidator)
    return graph.compare(mission, oids, offset)
  }
}
