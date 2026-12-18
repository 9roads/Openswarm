import '#types/http'
import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'
import db from '@adonisjs/lucid/services/db'
import Mission from '#models/mission'
import MissionPolicy from '#policies/mission_policy'
import SwarmException from '#exceptions/swarm_exception'

export default class MissionMiddleware {
  async handle(ctx: HttpContext, next: NextFn, options?: { slug: string }) {
    const mission = await Mission.resolve({ slug: options?.slug ?? ctx.params.mission })
    ctx.mission = mission
    const service = await mission.service()
    if (
      ['missions.artifact', 'missions.artifact_complete'].includes(ctx.route?.name ?? '') &&
      service.filePolicy
    )
      throw new SwarmException('artifacts_disabled', 403)
    if (Object.hasOwn(ctx.request.all(), 'mission') || Object.hasOwn(ctx.request.all(), 'repo'))
      throw new SwarmException('unexpected_scope', 422)
    if (ctx.request.method() === 'GET' && (options || ctx.route?.name === 'public_changes')) {
      await ctx.bouncer.with(MissionPolicy).authorize('view', mission)
      return next()
    }
    await ctx.bouncer.with(MissionPolicy).authorize('contribute', mission)
    const owner = ctx.auth.getUserOrFail().id
    const token = ctx.auth.use('api').user?.currentAccessToken
    if (ctx.auth.authenticatedViaGuard === 'api' && !token?.allows('contribute'))
      throw new SwarmException('missing_ability', 403)
    const name = token?.name
    const agent = await db
      .from('agents')
      .where({ owner })
      .whereNull('revoked_at')
      .where(ctx.auth.authenticatedViaGuard === 'api' ? { id: name ?? null } : { name: 'browser' })
      .first()
    if (!agent) throw new SwarmException('revoked_agent', 403)
    ctx.actor = { owner, agent: agent.id }
    return next()
  }
}
