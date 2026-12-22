import type { HttpContext } from '@adonisjs/core/http'

export default class CursorController {
  async show(ctx: HttpContext) {
    const { mission, response } = ctx
    response.header('Cache-Control', 'no-store')
    return ctx.serialize({
      research: String(mission.nextSeq),
      edition: String(mission.editionRevision),
    })
  }
}
