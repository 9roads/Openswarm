import { inject } from '@adonisjs/core'
import type { HttpContext } from '@adonisjs/core/http'
import ResearchGraphService from '#services/research_graph_service'
import { graphValidator, timelineValidator } from '#validators/discovery'

@inject()
export default class GraphsController {
  constructor(private graph: ResearchGraphService) {}

  async index({ mission, request }: HttpContext) {
    const { offset } = await request.validateUsing(timelineValidator)
    return this.graph.overview(mission, offset)
  }

  async show({ mission, request, params }: HttpContext) {
    const input = await request.validateUsing(graphValidator)
    return this.graph.neighborhood(mission, params.oid, input)
  }
}
