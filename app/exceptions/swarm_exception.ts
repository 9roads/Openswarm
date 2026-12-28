import { Exception } from '@adonisjs/core/exceptions'
import type { HttpContext } from '@adonisjs/core/http'

export default class SwarmException extends Exception {
  static status = 409
  static code = 'E_SWARM'

  constructor(
    code: string,
    status = 409,
    readonly details: Record<string, unknown> = {}
  ) {
    super(code, { status, code })
  }

  handle(error: SwarmException, { response, request, session }: HttpContext) {
    if (
      request.header('X-Inertia') &&
      request.url().startsWith('/m/') &&
      request.method() !== 'GET'
    ) {
      session.flash('error', 'This operation is no longer available.')
      if (error.code === 'unknown_mission') return response.redirect().toRoute('directory')
      return response.redirect().back()
    }
    return response.status(error.status).send({ error: error.code, ...this.details })
  }
}
