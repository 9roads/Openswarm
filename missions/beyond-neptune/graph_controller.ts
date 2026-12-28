import { inject } from '@adonisjs/core'
import type { HttpContext } from '@adonisjs/core/http'
import BeyondGraphTransformer from './transformers/beyond_graph_transformer.js'
import BeyondJournalService from './beyond_journal_service.js'

export default class GraphController {
  @inject()
  async index(ctx: HttpContext, journal: BeyondJournalService) {
    ctx.response.header('Cache-Control', 'no-store')
    return ctx.serialize(BeyondGraphTransformer.transform(await journal.graph(ctx.mission)))
  }
}
