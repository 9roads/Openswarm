import { inject } from '@adonisjs/core'
import type { HttpContext } from '@adonisjs/core/http'
import ArtifactVerificationService from '#services/artifact_verification_service'

export default class ArtifactCompletionsController {
  @inject()
  async store(
    { mission, actor, params, response }: HttpContext,
    artifacts: ArtifactVerificationService
  ) {
    const result = await artifacts.complete(mission, actor.owner, params.id)
    if ('state' in result) return response.accepted(result)
    return result
  }
}
