import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'

export default class AuthMiddleware {
  async handle({ auth }: HttpContext, next: NextFn, options: { guards: ('api' | 'web')[] }) {
    await auth.authenticateUsing(options.guards, { loginRoute: '/login' })
    return next()
  }
}
