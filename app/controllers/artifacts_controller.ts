import { inject } from '@adonisjs/core'
import type { HttpContext } from '@adonisjs/core/http'
import ArtifactVerificationService from '#services/artifact_verification_service'
import { artifactValidator } from '#validators/artifact'

@inject()
export default class ArtifactsController {
  constructor(private artifacts: ArtifactVerificationService) {}
  async store({ mission, actor, request, response }: HttpContext) {
    const input = await request.validateUsing(artifactValidator)
    response.header('Cache-Control', 'no-store')
    return this.artifacts.reserve(mission, actor, input)
  }
  async show({ mission, actor, params, response }: HttpContext) {
    response.header('Cache-Control', 'no-store')
    return this.artifacts.download(mission, actor.owner, params.id)
  }
}
