import { inject } from '@adonisjs/core'
import NeptuneService from './neptune_service.js'
import type { HttpContext } from '@adonisjs/core/http'
import type { SkyDirectory } from '#types/neptune'
import { dataset } from './checker.js'
import { answers, fields, practice, survey, training } from './survey.js'

export default class SkyController {
  @inject()
  async index({ mission, response }: HttpContext, service: NeptuneService): Promise<SkyDirectory> {
    response.header('Cache-Control', 'no-store')
    return {
      dataset,
      tracks: await service.progress.tracks(mission.slug),
      fields,
      leads: survey.leads,
      inventory: survey.inventory(),
      training,
      answers,
      ...(await service.progress.coverage(mission.slug)),
    }
  }

  show({ params }: HttpContext) {
    const field = params.field
    return (training.includes(field) ? practice : survey).display(field)
  }
}
