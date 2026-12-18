import '#types/http'
import { inject } from '@adonisjs/core'
import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'
import LfsAccessService from '#services/lfs_access_service'
import { lfsAuthorizationValidator } from '#validators/lfs'

// Git needs the credential challenge before the Batch API parses its objects.
@inject()
export default class LfsAuthenticationMiddleware {
  constructor(private access: LfsAccessService) {}

  async handle(ctx: HttpContext, next: NextFn) {
    const { headers } = await ctx.request.validateUsing(lfsAuthorizationValidator)
    const { mission, grant } = await this.access.authorize(
      ctx.params.mission,
      headers.authorization
    )
    ctx.mission = mission
    ctx.lfsGrant = grant
    return next()
  }
}
