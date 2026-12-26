import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'
import participant from '#config/participant'
import swarm from '#config/swarm'
import BeyondTransformer from '#transformers/beyond_transformer'
import MissionTransformer from '#transformers/mission_transformer'
import BaseInertiaMiddleware from '@adonisjs/inertia/inertia_middleware'

export default class InertiaMiddleware extends BaseInertiaMiddleware {
  share(ctx: HttpContext) {
    const slug = ctx.mission?.slug
    return {
      errors: ctx.inertia.always(this.getValidationErrors(ctx)),
      signedIn: ctx.inertia.always(Boolean(ctx.auth?.user)),
      beyondEnabled: ctx.inertia.always(swarm.beyond),
      researchEnabled: ctx.inertia.always(swarm.research),
      homeCommands: ctx.inertia.always(
        ctx.route?.name === 'home' && participant.origin
          ? MissionTransformer.connection('tracklets', participant.origin)
          : null
      ),
      missionCommands: ctx.inertia.always(
        slug && slug !== 'beyond-neptune'
          ? MissionTransformer.commands(slug, participant.origin)
          : null
      ),
      swarmPrompt: ctx.inertia.always(
        slug === 'beyond-neptune'
          ? BeyondTransformer.joinPrompt(participant.origin, participant.release)
          : null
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
