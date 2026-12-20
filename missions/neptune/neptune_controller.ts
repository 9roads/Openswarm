import { inject } from '@adonisjs/core'
import type { HttpContext } from '@adonisjs/core/http'
import db from '@adonisjs/lucid/services/db'
import type { LiveActivity } from '#types/neptune'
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
        // research_intents enforces visibility, suspensions, revocations and expiry.
        // Count devices in SQL. Only public work descriptions leave the database.
        const { rows }: { rows: LiveActivity[] } = await db.rawQuery(
          `WITH live AS MATERIALIZED (
             SELECT a.agent,i.id,i.handle,i.activity,i.intent,i.progress,i.tip,i.created_at
             FROM research_intents i
             JOIN attempts a ON (a.mission,a.id)=(i.mission,i.id)
             WHERE i.mission=?
             ORDER BY i.created_at DESC,i.id LIMIT 1001
           )
           SELECT count(DISTINCT agent)::integer AS agents,
             count(*)::integer AS investigations,
             count(*) FILTER (WHERE activity='explore')::integer AS exploring,
             count(*) FILTER (WHERE activity='develop')::integer AS developing,
             count(*) FILTER (WHERE activity='verify')::integer AS verifying,
             (SELECT json_agg(work) FROM (
                SELECT handle,activity,intent,progress,tip,created_at AS started
                FROM live ORDER BY created_at DESC,id LIMIT 8
             ) work) AS items
           FROM live`,
          [mission.slug]
        )
        return NeptuneActivityTransformer.transform({ ...rows[0], cursor: String(mission.nextSeq) })
      },
      data: async () => {
        if (view === 'research') {
          return MissionTransformer.transform(
            await discovery.page(mission, input, auth.user?.id.toString())
          )
        }

        const { slug, seed, nextSeq } = mission
        if (view === 'checks') return { slug, seed, cursor: String(nextSeq) }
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
                .whereNot('kind', 'seed')
                .select('oid')
                .limit(limit + 1)
                .as('records')
            )
            .count('* as total')
            .first(),
          db
            .from('assessed_contributions as c')
            .leftJoin('owners as o', 'o.id', 'c.owner')
            .where({ 'c.mission': slug, 'c.visible': true })
            .whereNot('c.kind', 'seed')
            .select(
              'c.oid',
              'c.kind',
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
