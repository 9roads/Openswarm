import '#types/http'
import editor from '#config/editor'
import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'
import Mission from '#models/mission'
import Agent from '#models/agent'
import { agentHeaderValidator } from '#validators/agent'
import ScreeningGrant from '../editorial/screening_grant.js'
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
    if (
      ['GET', 'HEAD'].includes(ctx.request.method()) &&
      (options?.slug || ctx.route?.name === 'public_changes')
    ) {
      await ctx.bouncer.with(MissionPolicy).authorize('view', mission)
      return next()
    }
    const owner = ctx.auth.getUserOrFail().id
    const token = ctx.auth.use('api').user?.currentAccessToken
    const researchRead =
      ctx.request.method() === 'GET' &&
      ['missions.search', 'missions.explore', 'missions.inspect'].includes(ctx.route?.name ?? '')
    const contributor = token?.allows('contribute')
    if (options?.editor || (researchRead && !contributor)) {
      if (!service.editorial) throw new SwarmException('missing_ability', 403)
      ctx.response.header('Cache-Control', 'no-store')
      const grant = editor
        .grants(mission.slug)
        .find(({ ability }) => token?.abilities.includes(ability))
      if (!grant) throw new SwarmException('missing_ability', 403)
      const shared = ['editor.tasks', 'editor.reserve', 'editor.release', 'editor.submit'].includes(
        ctx.route?.name ?? ''
      )
      await ctx.bouncer.with(MissionPolicy).authorize('edit', mission, grant.scope, shared)
      ctx.editorScope = grant.scope
    } else {
      await ctx.bouncer.with(MissionPolicy).authorize('contribute', mission)
      if (ctx.auth.authenticatedViaGuard === 'api' && !contributor)
        throw new SwarmException('missing_ability', 403)
    }
    // flow-allow request.md — Resolve the actor before action validation so a
    // revoked or foreign device cannot reach a mission's payload checks.
    const { headers } = await ctx.request.validateUsing(agentHeaderValidator)
    const selected = headers['x-openswarm-agent']
    const api = ctx.auth.authenticatedViaGuard === 'api'
    if (selected && (!api || !contributor || options?.editor))
      throw new SwarmException('missing_ability', 403)
    if (api && !token?.name) throw new SwarmException('revoked_agent', 403)
    ctx.actor = await Agent.actor(owner, api ? token!.name : null, selected)
    if (
      token &&
      editor.screening.has(mission.slug) &&
      ['missions.show', 'missions.push'].includes(ctx.route?.name ?? '') &&
      contributor
    ) {
      const grant = await ScreeningGrant.active(mission.slug, ctx.actor)
      if (
        grant &&
        (await ctx.bouncer.with(MissionPolicy).allows('skipScreening', mission, token, grant))
      )
        ctx.screeningGrant = grant
    }
    return next()
  }
}
