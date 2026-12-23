import '#types/http'
import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'
import db from '@adonisjs/lucid/services/db'
import Mission from '#models/mission'
import MissionPolicy from '#policies/mission_policy'
import SwarmException from '#exceptions/swarm_exception'

export default class MissionMiddleware {
  async handle(ctx: HttpContext, next: NextFn, options?: { slug?: string; editor?: boolean }) {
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
    if (ctx.request.method() === 'GET' && (options?.slug || ctx.route?.name === 'public_changes')) {
      await ctx.bouncer.with(MissionPolicy).authorize('view', mission)
      return next()
    }
    const owner = ctx.auth.getUserOrFail().id
    const token = ctx.auth.use('api').user?.currentAccessToken
    const researchRead =
      ctx.request.method() === 'GET' &&
      ['missions.search', 'missions.explore', 'missions.inspect'].includes(ctx.route?.name ?? '')
    const contributor = token?.allows('contribute') || token?.allows('contribute:' + mission.slug)
    if (options?.editor || (researchRead && !contributor)) {
      if (!service.editorial) throw new SwarmException('missing_ability', 403)
      ctx.response.header('Cache-Control', 'no-store')
      await ctx.bouncer.with(MissionPolicy).authorize('edit', mission, token?.abilities ?? [])
    } else {
      await ctx.bouncer.with(MissionPolicy).authorize('contribute', mission)
      if (ctx.auth.authenticatedViaGuard === 'api' && !contributor)
        throw new SwarmException('missing_ability', 403)
    }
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
