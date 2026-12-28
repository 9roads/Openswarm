import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'
import swarm from '#config/swarm'
import { boardRoutes } from '#start/mission_features'
import MissionTransformer from '#transformers/mission_transformer'
import BaseInertiaMiddleware from '@adonisjs/inertia/inertia_middleware'

export default class InertiaMiddleware extends BaseInertiaMiddleware {
  share(ctx: HttpContext) {
    const board = ctx.mission && boardRoutes.some((route) => route === ctx.route?.name)
    return {
      errors: ctx.inertia.always(this.getValidationErrors(ctx)),
      signedIn: ctx.inertia.always(Boolean(ctx.auth?.user)),
      researchEnabled: ctx.inertia.always(swarm.research),
      missionCommands: ctx.inertia.always(
        board ? MissionTransformer.commands(ctx.mission.slug) : undefined
      ),
    }
  }

  flash(ctx: HttpContext) {
    /**
     * Flash messages travel in the dedicated `flash` field of the page
     * object instead of props, and the client strips them from history
     * state so they never reappear when navigating back.
     */
    const { session } = ctx as Partial<HttpContext>

    const success: string | undefined = session?.flashMessages.get('success')
    const error: string | undefined = session?.flashMessages.get('error')

    return { success, error }
  }

  async handle(ctx: HttpContext, next: NextFn) {
    await this.init(ctx)

    const output = await next()
    this.dispose(ctx)

    return output
  }
}

declare module '@adonisjs/inertia/types' {
  type MiddlewareSharedProps = InferSharedProps<InertiaMiddleware>
  export interface SharedProps extends MiddlewareSharedProps {}
}
