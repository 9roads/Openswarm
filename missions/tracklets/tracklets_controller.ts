import { inject } from '@adonisjs/core'
import type { HttpContext } from '@adonisjs/core/http'
import db from '@adonisjs/lucid/services/db'
import MissionPolicy from '#policies/mission_policy'
import DiscoveryService from '#services/discovery_service'
import MissionTransformer from '#transformers/mission_transformer'
import TrackletTransformer from '#transformers/tracklet_transformer'
import { pageValidator } from '#validators/discovery'
import { catalog } from './catalog.js'

export default class TrackletsController {
  @inject()
  async index({ request, inertia, mission, bouncer }: HttpContext, discovery: DiscoveryService) {
    const input = await request.validateUsing(pageValidator)
    let current: ReturnType<typeof discovery.page> | undefined
    const page = () => (current ??= discovery.page(mission, input))
    return inertia.render('missions/tracklets/index', {
      data: async () =>
        MissionTransformer.transform(
          await page(),
          await bouncer.with(MissionPolicy).allows('contribute', mission)
        ),
      tracklet: async () => {
        const { selection } = await page()
        const {
          rows: [stats],
        } = await db.rawQuery(
          `SELECT count(*)::int AS total,
            count(*) FILTER(WHERE EXISTS(SELECT 1 FROM replications r WHERE r.mission=c.mission AND r.source=c.oid))::int AS replicated
            FROM tracks tr JOIN assessed_contributions c ON tr.mission=c.mission AND tr.oid=c.oid
            WHERE tr.mission=? AND c.visible AND NOT c.disputed AND NOT c.needs_review`,
          [mission.slug]
        )
        return TrackletTransformer.transform({
          selection,
          field: catalog[selection?.scope ?? 'toy-01'],
          total: stats.total,
          replicated: stats.replicated,
        })
      },
    })
  }
}
