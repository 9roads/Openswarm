import { inject } from '@adonisjs/core'
import type { HttpContext } from '@adonisjs/core/http'
import ResearchGraphService from '#services/research_graph_service'
import { timelineValidator } from '#validators/discovery'

export default class BranchesController {
  @inject()
  async show({ mission, request, params }: HttpContext, graph: ResearchGraphService) {
    const { offset } = await request.validateUsing(timelineValidator)
    return graph.branch(mission, params.oid, offset)
  }
}
