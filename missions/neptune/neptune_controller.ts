import { inject } from '@adonisjs/core'
import type { HttpContext } from '@adonisjs/core/http'
import db from '@adonisjs/lucid/services/db'
import DiscoveryService from '#services/discovery_service'
import MissionTransformer from '#transformers/mission_transformer'
import NeptuneTransformer from '#transformers/neptune_transformer'
import NeptuneActivityTransformer from '#transformers/neptune_activity_transformer'
import NeptuneResultTransformer from '#transformers/neptune_result_transformer'
import NeptuneService from './neptune_service.js'
import { fields, survey } from './survey.js'
import { neptunePageValidator } from './neptune_validator.js'

export default class NeptuneController {
  @inject()
  async index(
    { request, response, inertia, mission, auth }: HttpContext,
    discovery: DiscoveryService,
    service: NeptuneService
  ) {
    const input = await request.validateUsing(neptunePageValidator)
    const tab = request.input('view')
    let view = 'overview'
    if (input.candidate || input.candidateOffset !== undefined) view = 'checks'
    else if (input.track) view = 'survey'
    else if (input.oid || input.q !== undefined || input.offset !== undefined) view = 'research'
    else if (tab === 'results' || tab === 'survey' || tab === 'checks' || tab === 'research')
      view = tab

    if (view === 'overview') response.header('Cache-Control', 'no-store')
    return inertia.render('missions/neptune/index', {
      view,
      activity: async () => {
        if (view !== 'overview') return null
        const activity = await mission.activity()
        return NeptuneActivityTransformer.transform({
          ...activity,
          cursor: String(mission.nextSeq),
        })
      },
      data: async () => {
        if (view === 'research') {
          return MissionTransformer.transform(
            await discovery.page(mission, input, auth.user?.id.toString())
          )
        }

        const { slug, nextSeq } = mission
        if (view === 'checks') return { slug, cursor: String(nextSeq) }
        if (view === 'survey' || view === 'results') {
          const progress = await service.progress.read(slug)
          const results = NeptuneResultTransformer.transform({
            mission,
            progress,
            checklists:
              view === 'results'
                ? await service.investigations.checklistLinks(
                    slug,
                    progress.objects.map((object) => object.source)
                  )
                : {},
            objectives: service.research.objectives,
          })
          return view === 'survey' ? results : results.useVariant('forResults')
        }

        // One extra row distinguishes the exact count from a lower bound.
        const limit = 1000
        const [overview, coverage, tracks, publications, recent] = await Promise.all([
          service.progress.overview(slug),
          service.progress.coverage(slug),
          service.investigations.submitted(slug, limit + 1),
          db
            .from(
              db
                .from('contributions')
                .where({ mission: slug, visible: true })
                .select('oid')
                .limit(limit + 1)
                .as('records')
            )
            .count('* as total')
            .first(),
          db
            .from('assessed_contributions as c')
            .join('contributions as report', (j) =>
              j.on('report.mission', 'c.mission').on('report.oid', 'c.oid')
            )
            .leftJoin('owners as o', 'o.id', 'c.owner')
            .where({ 'c.mission': slug, 'c.visible': true })
            .select(
              'c.oid',
              'report.types',
              'c.summary',
              'c.created_at as created',
              'c.disputed',
              'c.needs_review as needsReview',
              'o.handle as owner'
            )
            .orderBy('c.created_at', 'desc')
            .orderBy('c.oid')
            .limit(4),
        ])
        return NeptuneTransformer.transform({
          mission,
          ...overview,
          recent,
          targets: survey.catalogue.length,
          fields,
          coverage,
          tracks,
          records: Number(publications!.total),
          limit,
        })
      },
    })
  }
}
