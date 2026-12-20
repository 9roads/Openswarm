import { inject } from '@adonisjs/core'
import type { HttpContext } from '@adonisjs/core/http'
import { browseValidator } from '#validators/discovery'
import { historyValidator } from './neptune_validator.js'
import { observationPageValidator } from './discovery_validator.js'
import CandidateInvestigations from './candidate_investigations.js'

@inject()
export default class CandidatesController {
  constructor(private candidates: CandidateInvestigations) {}

  async index({ mission, request, response }: HttpContext) {
    const { offset = 0 } = await request.validateUsing(browseValidator)
    response.header('Cache-Control', 'no-store')
    return this.candidates.list(mission.slug, offset)
  }

  async show({ mission, params, request, response }: HttpContext) {
    const { offset = 0, check } = await request.validateUsing(historyValidator)
    const { observationOffset = 0 } = await request.validateUsing(observationPageValidator)
    response.header('Cache-Control', 'no-store')
    return this.candidates.detail(mission.slug, params.source, offset, check, observationOffset)
  }
}
